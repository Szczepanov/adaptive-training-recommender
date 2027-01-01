import { collection, doc, documentId, getDoc, getDocs, limit, orderBy, query, runTransaction, startAfter, type DocumentData, type QueryDocumentSnapshot, type Transaction } from 'firebase/firestore';
import { getDb } from '../firebase';
import type {
    ExternalPlanHeader,
    ExternalPlanPlacement,
    ExternalPlanRevisionActivation,
    ExternalTrainingPlan,
} from '../engine/models';
import type { DataIssue, DataState } from '../engine/dataState';
import { validateExternalPlanPlacement } from '../engine/validation';
import { computeContentHash } from '../engine/externalPlanHash';
import { getErrorCode, getErrorMessage } from '../utils/errors';
import { type ExternalTrainingPlanV2 } from '../sessions/externalPlanV2';
import { type ExternalTrainingPlanV3 } from '../sessions/externalPlanV3';
import { type ExternalTrainingPlanV4 } from '../sessions/externalPlanV4';
import { EXTERNAL_PLAN_SCHEMA_V5, type ExternalTrainingPlanV5 } from '../sessions/externalPlanV5';
import { EXTERNAL_PLAN_SCHEMA_V6, type ExternalTrainingPlanV6 } from '../sessions/externalPlanV6';
import { validateAnyExternalTrainingPlan, validateExternalPlanImport } from '../sessions/externalPlanValidation';
import { isValidDate } from '../engine/validation';
import { getLocalDateString } from '../utils/localDate';
import { declaredSessionReplacements, validateReplacementsAgainstPrevious } from '../sessions/externalPlanReplacements';
import type { AnyExternalTrainingPlan } from '../sessions/externalPlanV2';
import { planViewFixedActivityWindow, replacementReadRange, supersedeDeclaredSessions, type ReplacementContext } from './externalPlanSupersession';
import {
    PLACEMENT_HISTORY_TRUNCATED_OPERATION,
    PLACEMENT_PREVIOUS_STATE_REASONS,
    type PlacementEvent,
    type PlacementPreviousStateReason,
} from '../ledger/placementHistory';
import { PlacementChangedError, SessionStartedError } from '../planShift/errors';
import { stageCoachChange, type CoachWriteContext } from '../coaching/coachWrite';
import { currentPlacementMeta, nextSetBy, type AutoShiftRecord, type PlacementMeta, type PlacementOrigin, type PlacementSetBy } from '../planShift/placementMeta';
import { releaseRetainedReads } from './firestoreReadRetention';

/**
 * Placement history is read per revision in document-id-ordered pages, the paging pattern of
 * `competitionOutcomeService.listOutcomesWithDiagnostics`. Each user save appends one event, so
 * the hard bound is far above a realistic revision (two moves a day for over two years). One
 * extra sentinel document detects truncation, reported as UNAVAILABLE with
 * `PLACEMENT_HISTORY_TRUNCATED_OPERATION`, never as complete history
 * (docs/architecture/ledger-export-contract.md).
 */
export const PLACEMENT_HISTORY_PAGE_SIZE = 200;
export const PLACEMENT_HISTORY_MAX_SCANNED_EVENTS = 2000;
export { PLACEMENT_HISTORY_TRUNCATED_OPERATION };
const PLACEMENT_ORIGINS: readonly PlacementOrigin[] = ['athlete', 'coach', 'auto_shift'];

interface PreviousOverlay {
    overlay: ExternalPlanPlacement | null;
    /** `placement_meta`: whether a document exists, and its content when it describes `overlay`. */
    hasMeta?: boolean;
    meta?: PlacementMeta | null;
    invalid?: PlacementPreviousStateReason;
    /** Canonical ISO `updatedAt` read from a corrupt overlay, used only to order the repair event. */
    invalidUpdatedAt?: string;
}

/**
 * A placement write refused for a reason a caller can report as its own issue. Messages are
 * the ones `savePlacement` has always thrown; `code` lets a revision import map them (#1172).
 */
export class PlacementWriteError extends Error {
    readonly code: 'owner-mismatch' | 'successor-conflict' | 'successor-required' | 'invalid-successor';
    readonly sessionId?: string;

    constructor(code: PlacementWriteError['code'], message: string, sessionId?: string) {
        super(message);
        this.name = 'PlacementWriteError';
        this.code = code;
        if (sessionId !== undefined) this.sessionId = sessionId;
    }
}

/** ADR-0055 additions to a placement save. Omitted entirely by the athlete's own moves. */
export interface PlacementSaveOptions {
    /** `updatedAt` of the overlay the caller read; null means there was none. */
    expectedUpdatedAt?: string | null;
    /** Who decides these dates. A coach context implies `coach`. Default: the athlete. */
    origin?: 'athlete' | 'auto_shift';
    coach?: CoachWriteContext;
    /** Recorded only by the automatic shift. */
    autoShift?: Omit<AutoShiftRecord, 'eventId'>;
    /** Exact attribution for an undo; otherwise derived from what changed. */
    setBy?: PlacementSetBy;
    /** Extra transaction reads that may refuse the save, run before any write. */
    verify?: (transaction: Transaction) => Promise<void>;
}

/**
 * A stored overlay that names another owner is a security signal, never repairable corruption.
 * The rule applies whether or not the rest of the document parses: a string `userId` that is
 * not the caller's. `getPlacementState` reports it as `owner-mismatch`; `savePlacement` refuses it.
 */
export function placementClaimsOtherOwner(raw: unknown, userId: string): boolean {
    const claimedOwner = raw && typeof raw === 'object' ? (raw as { userId?: unknown }).userId : undefined;
    return typeof claimedOwner === 'string' && claimedOwner !== userId;
}

const canonicalInstant = (value: unknown): string | undefined => typeof value === 'string'
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value ? value : undefined;

/**
 * Classifies the overlay a save is about to replace. Corruption is recoverable and recorded;
 * a document that claims another owner is a security signal and is never overwritten.
 */
function readPreviousOverlay(source: 'current' | 'legacy' | null, raw: unknown, userId: string,
    planId: string, revision: number): PreviousOverlay {
    if (!source) return { overlay: null };
    if (placementClaimsOtherOwner(raw, userId)) {
        throw new PlacementWriteError('owner-mismatch', 'Previous placement overlay belongs to another owner');
    }
    const invalid = (reason: PlacementPreviousStateReason): PreviousOverlay => {
        const updatedAt = raw && typeof raw === 'object' ? canonicalInstant((raw as { updatedAt?: unknown }).updatedAt) : undefined;
        return { overlay: null, invalid: reason, ...(updatedAt ? { invalidUpdatedAt: updatedAt } : {}) };
    };
    const parsed = validateExternalPlanPlacement(raw);
    if (!parsed.isValid || !parsed.data) return invalid(`${source}-schema-invalid`);
    if (parsed.data.planId !== planId) return invalid(`${source}-identity-mismatch`);
    // A legacy overlay of another revision is simply not applicable; a revision-scoped one is corrupt.
    if (parsed.data.revision !== revision) return source === 'current' ? invalid('current-identity-mismatch') : { overlay: null };
    return { overlay: parsed.data };
}

/** Re-exported so existing callers keep one import site. The implementation lives in
 * `engine/externalPlanHash.ts` because `replay.ts` verifies against it and must not pull
 * a Firestore-bound module into the audit path. */
export { computeContentHash } from '../engine/externalPlanHash';

export interface ImportResult {
    header: ExternalPlanHeader;
    plan: ExternalTrainingPlan | ExternalTrainingPlanV2 | ExternalTrainingPlanV3 | ExternalTrainingPlanV4 | ExternalTrainingPlanV5 | ExternalTrainingPlanV6;
}

/**
 * `external-plan@5` materializes intent blocks into a separate live collection. Until the
 * IntentBlock domain gains an explicit retirement/tombstone operation, omission from a newer
 * source-plan revision cannot safely mean deletion: the prior materialized block would remain
 * independently selectable. Preserve every previously-authored block id across source-plan
 * revisions so supersession is always explicit through another revision of that same block.
 */
function validateIntentBlockSupersession(
    previous: { planId: string; intentBlocks?: { id: string }[] },
    next: ImportResult['plan'],
    userId: string,
): DataIssue[] {
    const previousIds = new Set((previous.intentBlocks ?? []).map(block => block.id));
    if (previousIds.size === 0) return [];

    const documentPath = `users/${userId}/external_plans/${previous.planId}`;
    if (next.schema !== EXTERNAL_PLAN_SCHEMA_V5 && next.schema !== EXTERNAL_PLAN_SCHEMA_V6) {
        return [{
            code: 'intent-block-retirement-unsupported',
            field: 'schema',
            documentPath,
        }];
    }

    const nextIds = new Set((next.intentBlocks ?? []).map(block => block.id));
    return [...previousIds]
        .filter(blockId => !nextIds.has(blockId))
        .map(blockId => ({
            code: 'intent-block-retirement-unsupported',
            field: `intentBlocks.${blockId}`,
            documentPath,
        }));
}

function revisionNotNewer(userId: string, planId: string): DataState<ImportResult> {
    return {
        status: 'INVALID',
        issues: [{ code: 'revision-not-newer', field: 'revision', documentPath: `users/${userId}/external_plans/${planId}` }],
    };
}

/** ADR-0055 additions to an import: attribution, and dates to store with the new revision. */
export interface PlanImportOptions {
    coach?: CoachWriteContext;
    /** Placement of the new revision, committed with it. */
    placement?: { assignments: ExternalPlanPlacement['assignments'] };
    /**
     * The state the editor opened with: the stored revision and its overlay version (null when
     * there was no overlay). The import is refused when either has changed since.
     */
    expected?: { revision: number; placementUpdatedAt: string | null };
    verify?: (transaction: Transaction) => Promise<void>;
}

const planChanged = (userId: string, planId: string): DataState<ImportResult> => ({
    status: 'INVALID',
    issues: [{ code: 'plan-changed', field: 'revision', documentPath: `users/${userId}/external_plans/${planId}` }],
});

interface PlacementChange {
    next: ExternalPlanPlacement;
    event: PlacementEvent;
}

function validatedPlacement(userId: string, placement: Omit<ExternalPlanPlacement, 'userId' | 'updatedAt'>, now: Date): void {
    const parsed = validateExternalPlanPlacement({ ...placement, userId, updatedAt: now.toISOString() });
    if (!parsed.isValid) {
        throw new Error(`Invalid placement overlay: ${parsed.errors.map(error => `${error.field}: ${error.message}`).join('; ')}`);
    }
}

/**
 * The new overlay and its immutable history event. Successor rules: a superseded assignment
 * needs an explicit successor in a newer revision, a recorded successor is never replaced,
 * and an unchanged earlier supersession without one stays as it was.
 */
function buildPlacementChange(userId: string, placement: Omit<ExternalPlanPlacement, 'userId' | 'updatedAt'>,
    successors: PlacementEvent['successors'], now: Date, prior: PreviousOverlay): PlacementChange {
    const applicable = prior.overlay;
    const existing = applicable?.successors ?? {};
    const retained: PlacementEvent['successors'] = {};
    for (const assignment of placement.assignments) {
        if (assignment.status !== 'superseded') continue;
        const wasSuperseded = applicable?.assignments.some(item => item.sessionId === assignment.sessionId && item.status === 'superseded');
        const priorSuccessor = wasSuperseded ? existing[assignment.sessionId] : undefined;
        const supplied = successors[assignment.sessionId];
        if (priorSuccessor && supplied && (priorSuccessor.revision !== supplied.revision || priorSuccessor.sessionId !== supplied.sessionId)) {
            throw new PlacementWriteError('successor-conflict', 'Cannot replace an existing placement successor', assignment.sessionId);
        }
        const successor = supplied ?? priorSuccessor;
        if (!successor && applicable?.assignments.some(item => item.sessionId === assignment.sessionId
            && item.status === 'superseded' && item.date === assignment.date)) continue;
        if (!successor || !Number.isSafeInteger(successor.revision) || successor.revision <= placement.revision
            || typeof successor.sessionId !== 'string' || !successor.sessionId) {
            throw new PlacementWriteError('successor-required', 'Superseded placement requires an explicit successor in a newer revision', assignment.sessionId);
        }
        retained[assignment.sessionId] = successor;
    }
    if (Object.keys(successors).some(id => !placement.assignments.some(item => item.sessionId === id && item.status === 'superseded'))) {
        throw new PlacementWriteError('invalid-successor', 'Invalid placement successor');
    }
    // A repair event is floored after the corrupt overlay's own canonical instant too.
    const previousTime = applicable ? Date.parse(applicable.updatedAt)
        : prior.invalidUpdatedAt ? Date.parse(prior.invalidUpdatedAt) : NaN;
    const recordedAt = new Date(Math.max(now.getTime(), Number.isFinite(previousTime) ? previousTime + 1 : 0)).toISOString();
    const next: ExternalPlanPlacement = { ...placement, userId, successors: retained, updatedAt: recordedAt };
    const event: PlacementEvent = { userId, planId: placement.planId, revision: placement.revision,
        changedOn: getLocalDateString(new Date(recordedAt)), recordedAt, previous: applicable?.assignments ?? [],
        assignments: next.assignments, successors: retained,
        ...(prior.invalid ? { previousState: 'invalid' as const, previousStateReason: prior.invalid } : {}) };
    return { next, event };
}

/**
 * #1172: the occurrences and fixed activities the replacement checks read, over the ranges
 * preflight reads: occurrences across both revisions, fixed activities for the plan view's week
 * starting at the Warsaw date of `now`, the instant the import fixed before its transaction. A Firestore transaction cannot run these range queries, so they are plain
 * reads made after the import transaction's own reads and before any write. The started or
 * completed check is therefore best-effort against a session started between this read and
 * the commit; the import preview runs the same check first. Lazily imported so storing a plan
 * without declarations never loads the occurrence service. A failed read rejects the import.
 */
async function readReplacementContext(userId: string, plan: ImportResult['plan'],
    previousPlan: AnyExternalTrainingPlan, now: Date): Promise<ReplacementContext> {
    const [{ sessionOccurrenceService }, { fixedActivityService }] = await Promise.all([
        import('./sessionOccurrenceService'), import('./fixedActivityService')]);
    const range = replacementReadRange(plan, previousPlan);
    const planViewWindow = planViewFixedActivityWindow(getLocalDateString(now));
    const [occurrences, fixed] = await Promise.all([
        sessionOccurrenceService.getOccurrencesInRangeState(userId, range.start, range.end),
        fixedActivityService.getActivitiesInRangeState(userId, planViewWindow.start, planViewWindow.end),
    ]);
    const valuesOf = <T>(state: DataState<T[]>): T[] | null =>
        state.status === 'MISSING' ? [] : state.status === 'AVAILABLE' ? state.data : null;
    const [occurrenceData, fixedData] = [valuesOf(occurrences), valuesOf(fixed)];
    if (!occurrenceData || !fixedData) {
        throw new Error('Could not read session occurrences or fixed activities to check the replaced sessions');
    }
    return { occurrences: occurrenceData, fixedActivities: fixedData };
}

/** Strict check of one stored history event against the path it was read from. */
function isValidPlacementEvent(event: PlacementEvent, userId: string, planId: string, revision: number): boolean {
    const validAssignments = (assignments: PlacementEvent['assignments']) => validateExternalPlanPlacement({
        userId, planId, revision, assignments, updatedAt: '',
    }).isValid;
    return !(!event || typeof event !== 'object' || event.userId !== userId || event.planId !== planId || event.revision !== revision
        || !isValidDate(event.changedOn) || typeof event.recordedAt !== 'string'
        || !Number.isFinite(Date.parse(event.recordedAt))
        || new Date(event.recordedAt).toISOString() !== event.recordedAt
        || !validAssignments(event.previous) || !validAssignments(event.assignments)
        || !(event.origin === undefined || PLACEMENT_ORIGINS.includes(event.origin))
        || !(event.changedBy === undefined || typeof event.changedBy === 'string')
        || (event.previousState === undefined ? event.previousStateReason !== undefined
            : event.previousState !== 'invalid' || event.previous.length > 0
                || !PLACEMENT_PREVIOUS_STATE_REASONS.includes(event.previousStateReason as PlacementPreviousStateReason))
        || !event.successors || typeof event.successors !== 'object' || Array.isArray(event.successors)
        || Object.values(event.successors).some(value => !value || !Number.isSafeInteger(value.revision)
            || value.revision <= revision || typeof value.sessionId !== 'string' || !value.sessionId)
        || event.assignments.some(assignment => assignment.status === 'superseded' && !event.successors[assignment.sessionId]
            && !event.previous.some(previous => previous.sessionId === assignment.sessionId
                && previous.status === 'superseded' && previous.date === assignment.date)));
}

/** User-scoped persistence for externally-authored plans. A stored revision is immutable:
 * this service only ever creates one, never updates or deletes it. Rescheduling belongs to
 * the placement overlay, and an AI adjustment is a new revision. */
export class ExternalPlanService {
    private headerRef(userId: string, planId: string) {
        return doc(getDb(), 'users', userId, 'external_plans', planId);
    }

    private revisionRef(userId: string, planId: string, revision: number) {
        return doc(getDb(), 'users', userId, 'external_plans', planId, 'revisions', String(revision));
    }

    private placementRef(userId: string, planId: string, revision: number) {
        return doc(getDb(), 'users', userId, 'external_plans', planId, 'revisions', String(revision), 'placement', 'current');
    }

    private legacyPlacementRef(userId: string, planId: string) {
        return doc(getDb(), 'users', userId, 'external_plans', planId, 'placement', 'current');
    }

    private placementMetaRef(userId: string, planId: string, revision: number) {
        return doc(getDb(), 'users', userId, 'external_plans', planId, 'revisions', String(revision), 'placement_meta', 'current');
    }

    private activationRef(userId: string, planId: string, revision: number) {
        return doc(getDb(), 'users', userId, 'external_plans', planId, 'activations', String(revision));
    }

    /**
     * Validates and stores one revision. Rejects before writing anything: a plan that is
     * only partly understood must not be half-stored, because a silently dropped session
     * is a session the athlete believes was imported.
     *
     * Re-importing byte-identical immutable revision content is an idempotent success. This
     * matters for `external-plan@5`: plan storage and intent-block activation are deliberately
     * separate, so a transient activation failure can be retried without inventing a new plan
     * revision. Same-revision content that differs from the stored immutable bytes still fails.
     *
     * `supersededFrom` records the date this revision takes effect. Days already
     * adjudicated keep their persisted recommendations and audits regardless.
     */
    async import(userId: string, raw: unknown, effectiveFromOverride: string | null = null,
        options: PlanImportOptions = {}): Promise<DataState<ImportResult>> {
        const result = await this.importRevision(userId, raw, effectiveFromOverride, options);
        if (options.coach) releaseRetainedReads();
        return result;
    }

    private async importRevision(userId: string, raw: unknown, effectiveFromOverride: string | null,
        options: PlanImportOptions): Promise<DataState<ImportResult>> {
        const parsed = validateExternalPlanImport(raw);
        if (!parsed.isValid || !parsed.data) {
            const issues: DataIssue[] = parsed.errors.map(error => ({
                code: 'schema-validation-failed',
                field: error.field,
                documentPath: `users/${userId}/external_plans/${typeof (raw as { planId?: unknown })?.planId === 'string' ? (raw as { planId: string }).planId : 'unknown'}`,
            }));
            return { status: 'INVALID', issues };
        }

        const plan = parsed.data;
        const effectiveFrom = effectiveFromOverride ?? plan.startDate;
        if (!isValidDate(effectiveFrom)) {
            return { status: 'INVALID', issues: [{ code: 'invalid-effective-date', field: 'effectiveFrom', documentPath: `users/${userId}/external_plans/${plan.planId}` }] };
        }
        try {
            const nowDate = new Date();
            const now = nowDate.toISOString();
            const contentHash = await computeContentHash(plan);
            return await runTransaction(getDb(), async transaction => {
                const headerRef = this.headerRef(userId, plan.planId);
                const revisionRef = this.revisionRef(userId, plan.planId, plan.revision);
                const activationRef = this.activationRef(userId, plan.planId, plan.revision);
                const [existing, sameRevision, sameActivation] = await Promise.all([
                    transaction.get(headerRef),
                    transaction.get(revisionRef),
                    transaction.get(activationRef),
                ]);
                const existingHeader = existing.exists() ? existing.data() as ExternalPlanHeader : null;
                if (options.expected && existingHeader?.revision !== options.expected.revision && existingHeader?.revision !== plan.revision) {
                    return planChanged(userId, plan.planId);
                }
                let predecessorActivationToWrite: ExternalPlanRevisionActivation | null = null;
                // #1172: the stored revision a newer one may declare session replacements against.
                let replacedRevision: AnyExternalTrainingPlan | null = null;
                if (existingHeader) {
                const storedRevision = existingHeader.revision;
                if (typeof storedRevision === 'number' && plan.revision < storedRevision) {
                    return revisionNotNewer(userId, plan.planId);
                }

                if (typeof storedRevision === 'number') {
                    // Intent blocks become independent persisted artifacts after v5 activation.
                    // A safe supersession or idempotent-retry decision therefore requires the
                    // immutable predecessor itself, not just the mutable header: if those bytes
                    // are missing, malformed, or stored under the wrong identity we cannot prove
                    // what live intent blocks or immutable content the header actually represents.
                    const previousDocumentPath = `users/${userId}/external_plans/${plan.planId}/revisions/${storedRevision}`;
                    const previousSnapshot = plan.revision === storedRevision ? sameRevision : await transaction.get(this.revisionRef(userId, plan.planId, storedRevision));
                    if (!previousSnapshot.exists()) {
                        return {
                            status: 'INVALID',
                            issues: [{
                                code: 'superseded-revision-missing',
                                field: 'revision',
                                documentPath: previousDocumentPath,
                            }],
                        };
                    }

                    const previousParsed = validateAnyExternalTrainingPlan(previousSnapshot.data());
                    if (
                        !previousParsed.isValid
                        || !previousParsed.data
                        || previousParsed.data.planId !== plan.planId
                        || previousParsed.data.revision !== storedRevision
                    ) {
                        return {
                            status: 'INVALID',
                            issues: [{
                                code: 'superseded-revision-invalid',
                                field: 'revision',
                                documentPath: previousDocumentPath,
                            }],
                        };
                    }

                    if (plan.revision === storedRevision) {
                        const storedHash = await computeContentHash(previousParsed.data);
                        if (storedHash !== contentHash || existingHeader.contentHash !== storedHash) {
                            return {
                                status: 'INVALID',
                                issues: [{
                                    code: 'immutable-revision-conflict',
                                    field: 'revision',
                                    documentPath: previousDocumentPath,
                                }],
                            };
                        }
                        const persistedActivation = sameActivation.exists()
                            ? sameActivation.data() as ExternalPlanRevisionActivation
                            : null;
                        if (persistedActivation && (
                            persistedActivation.effectiveFrom !== effectiveFrom
                            || persistedActivation.contentHash !== storedHash
                            || persistedActivation.userId !== userId
                            || persistedActivation.planId !== plan.planId
                        )) {
                            return { status: 'INVALID', issues: [{ code: 'immutable-activation-conflict', field: 'effectiveFrom', documentPath: `users/${userId}/external_plans/${plan.planId}/activations/${plan.revision}` }] };
                        }
                        if (!persistedActivation) {
                            const legacyDate = existingHeader.supersededFrom ?? previousParsed.data.startDate;
                            if (existingHeader.revision !== plan.revision || legacyDate !== effectiveFrom) {
                                return { status: 'INVALID', issues: [{ code: 'activation-history-unavailable', field: 'effectiveFrom', documentPath: `users/${userId}/external_plans/${plan.planId}/activations/${plan.revision}` }] };
                            }
                            if (options.coach) stageCoachChange(transaction, userId, options.coach);
                            transaction.set(activationRef, {
                                userId, planId: plan.planId, revision: plan.revision, contentHash: storedHash,
                                effectiveFrom, activatedAt: existingHeader.importedAt,
                            } as unknown as DocumentData);
                        }
                        return { status: 'AVAILABLE', data: { header: existingHeader, plan }, revision: storedHash };
                    }

                    const predecessorActivation = await transaction.get(this.activationRef(userId, plan.planId, storedRevision));
                    const predecessorHash = await computeContentHash(previousParsed.data);
                    if (predecessorHash !== existingHeader.contentHash) {
                        return { status: 'INVALID', issues: [{ code: 'superseded-revision-hash-mismatch', field: 'revision', documentPath: previousDocumentPath }] };
                    }
                    const predecessorEffectiveFrom = predecessorActivation.exists()
                        ? (predecessorActivation.data() as ExternalPlanRevisionActivation).effectiveFrom
                        : existingHeader.supersededFrom ?? previousParsed.data.startDate;
                    if (effectiveFrom < predecessorEffectiveFrom) {
                        return { status: 'INVALID', issues: [{ code: 'activation-date-regression', field: 'effectiveFrom', documentPath: `users/${userId}/external_plans/${plan.planId}` }] };
                    }

                    if (previousParsed.data.schema === EXTERNAL_PLAN_SCHEMA_V5 || previousParsed.data.schema === EXTERNAL_PLAN_SCHEMA_V6) {
                        const supersessionIssues = validateIntentBlockSupersession(previousParsed.data, plan, userId);
                        if (supersessionIssues.length > 0) {
                            return { status: 'INVALID', issues: supersessionIssues };
                        }
                    }
                    replacedRevision = previousParsed.data;
                    if (!predecessorActivation.exists()) {
                        predecessorActivationToWrite = {
                            userId,
                            planId: plan.planId,
                            revision: storedRevision,
                            contentHash: predecessorHash,
                            effectiveFrom: predecessorEffectiveFrom,
                            activatedAt: existingHeader.importedAt,
                        };
                    }
                }
                } else if (sameRevision.exists() || sameActivation.exists()) {
                    return { status: 'INVALID', issues: [{ code: 'orphaned-plan-revision', field: 'revision', documentPath: `users/${userId}/external_plans/${plan.planId}/revisions/${plan.revision}` }] };
                }

            // Same transaction as the activation: the successor links commit with it or not at all,
            // and an identical retry returns above before reaching this point.
            const supersession = await this.prepareDeclaredSupersession(transaction, userId, plan, replacedRevision, nowDate);
            if (Array.isArray(supersession)) return { status: 'INVALID', issues: supersession };
            if (options.expected) {
                const prior = supersession?.prior ?? await this.readPlacementPrior(transaction, userId, plan.planId, options.expected.revision);
                if ((prior.overlay?.updatedAt ?? null) !== options.expected.placementUpdatedAt) return planChanged(userId, plan.planId);
            }
            const placementChange = options.placement ? this.prepareNewPlacement(userId, plan, options, nowDate) : null;
            await options.verify?.(transaction);

            const header: ExternalPlanHeader = {
                userId,
                planId: plan.planId,
                revision: plan.revision,
                title: plan.title,
                startDate: plan.startDate,
                weekCount: plan.weekCount,
                contentHash,
                importedAt: now,
                supersededFrom: effectiveFrom,
                updatedAt: now,
            };
            const activation: ExternalPlanRevisionActivation = {
                userId, planId: plan.planId, revision: plan.revision, contentHash,
                effectiveFrom, activatedAt: now,
            };
            if (predecessorActivationToWrite) {
                transaction.set(this.activationRef(userId, plan.planId, predecessorActivationToWrite.revision), predecessorActivationToWrite as unknown as DocumentData);
            }
            if (supersession) this.stagePlacementChange(transaction, userId, supersession.change, supersession.prior, options);
            if (placementChange) this.stagePlacementChange(transaction, userId, placementChange, { overlay: null }, options);
            if (options.coach) stageCoachChange(transaction, userId, options.coach);
            transaction.set(revisionRef, plan as unknown as DocumentData);
            transaction.set(activationRef, activation as unknown as DocumentData);
            transaction.set(headerRef, header as unknown as DocumentData);
            return { status: 'AVAILABLE', data: { header, plan }, revision: header.contentHash };
            });
        } catch (error: unknown) {
            // A refused check is the caller's to handle; nothing was written.
            if (error instanceof PlacementChangedError || error instanceof SessionStartedError) throw error;
            if (getErrorCode(error) === 'permission-denied' && await this.hasNewerStoredRevision(userId, plan.planId, plan.revision)) {
                return revisionNotNewer(userId, plan.planId);
            }
            console.error('[ExternalPlanService.import] Failed:', error);
            return {
                status: 'UNAVAILABLE',
                operation: 'import external plan',
                retryable: getErrorCode(error) !== 'permission-denied',
                message: getErrorMessage(error),
            };
        }
    }

    /**
     * A concurrent import of a newer revision can commit between this transaction's reads and
     * its commit. Security rules then reject the stale header update (`revision` may not
     * regress) with `permission-denied`, which the SDK does not retry, so the transaction never
     * re-reads and reaches its own `revision-not-newer` check. One header re-read tells that
     * race apart from a genuine denial. If the re-read itself fails, the caller keeps the
     * original denial.
     */
    private async hasNewerStoredRevision(userId: string, planId: string, revision: number): Promise<boolean> {
        try {
            const snapshot = await getDoc(this.headerRef(userId, planId));
            const storedRevision = snapshot.exists() ? (snapshot.data() as Partial<ExternalPlanHeader>).revision : undefined;
            return typeof storedRevision === 'number' && storedRevision > revision;
        } catch {
            return false;
        }
    }

    async getHeaderState(userId: string, planId: string): Promise<DataState<ExternalPlanHeader>> {
        try {
            const snapshot = await getDoc(this.headerRef(userId, planId));
            if (!snapshot.exists()) return { status: 'MISSING' };
            const data = snapshot.data() as ExternalPlanHeader;
            if (data.userId !== userId) {
                return { status: 'INVALID', issues: [{ code: 'owner-mismatch', documentPath: `users/${userId}/external_plans/${planId}` }] };
            }
            if (data.planId !== planId) {
                return { status: 'INVALID', issues: [{ code: 'path-identity-mismatch', field: 'planId', documentPath: `users/${userId}/external_plans/${planId}` }] };
            }
            return { status: 'AVAILABLE', data, revision: data.contentHash };
        } catch (error: unknown) {
            console.error('[ExternalPlanService.getHeaderState] Failed:', error);
            return {
                status: 'UNAVAILABLE',
                operation: 'read external plan header',
                retryable: getErrorCode(error) !== 'permission-denied',
                message: getErrorMessage(error),
            };
        }
    }

    /**
     * Takes a plan the app cannot read out of use. Its revisions and activations are
     * immutable and stay stored, so a corrected plan needs a new plan id: with the old one, a
     * later activation could take over again.
     */
    async removePlan(userId: string, planId: string): Promise<void> {
        await runTransaction(getDb(), async transaction => { transaction.delete(this.headerRef(userId, planId)); });
        releaseRetainedReads();
    }

    /** Re-validates on read. A revision that no longer satisfies the contract -- because
     * the contract moved, or the document was tampered with -- is `INVALID`, never coerced. */
    async getRevisionState(userId: string, planId: string, revision: number): Promise<DataState<ExternalTrainingPlan | ExternalTrainingPlanV2 | ExternalTrainingPlanV3 | ExternalTrainingPlanV4 | ExternalTrainingPlanV5 | ExternalTrainingPlanV6>> {
        const documentPath = `users/${userId}/external_plans/${planId}/revisions/${revision}`;
        try {
            const snapshot = await getDoc(this.revisionRef(userId, planId, revision));
            if (!snapshot.exists()) return { status: 'MISSING' };
            const parsed = validateAnyExternalTrainingPlan(snapshot.data());
            if (!parsed.isValid || !parsed.data) {
                return {
                    status: 'INVALID',
                    issues: parsed.errors.map(error => ({
                        code: 'schema-validation-failed',
                        field: error.field,
                        documentPath,
                    })),
                };
            }
            // The immutable revision's identity is part of replay provenance. A valid plan
            // stored under the wrong path is still invalid evidence: trusting its internal
            // identifiers would let the path requested by the audit and the bytes actually
            // replayed disagree about which revision was adjudicated.
            if (parsed.data.planId !== planId || parsed.data.revision !== revision) {
                return {
                    status: 'INVALID',
                    issues: [{
                        code: 'path-identity-mismatch',
                        field: parsed.data.planId !== planId ? 'planId' : 'revision',
                        documentPath,
                    }],
                };
            }
            return { status: 'AVAILABLE', data: parsed.data, revision: String(revision) };
        } catch (error: unknown) {
            return { status: 'UNAVAILABLE', operation: 'read external plan revision', retryable: getErrorCode(error) !== 'permission-denied' };
        }
    }

    async listPlanIds(userId: string): Promise<DataState<string[]>> {
        try {
            const snapshot = await getDocs(collection(getDb(), 'users', userId, 'external_plans'));
            return { status: 'AVAILABLE', data: snapshot.docs.map(item => item.id).sort(), revision: null };
        } catch (error: unknown) {
            return { status: 'UNAVAILABLE', operation: 'list external plans', retryable: getErrorCode(error) !== 'permission-denied' };
        }
    }

    async getActivationState(userId: string, planId: string): Promise<DataState<ExternalPlanRevisionActivation[]>> {
        const documentPath = `users/${userId}/external_plans/${planId}/activations`;
        try {
            const snapshot = await getDocs(collection(getDb(), 'users', userId, 'external_plans', planId, 'activations'));
            const activationDocs = snapshot.docs.map(item => ({
                id: item.id,
                data: item.data() as ExternalPlanRevisionActivation,
            }));
            const pathMismatch = activationDocs.find(item => String(item.data.revision) !== item.id);
            if (pathMismatch) {
                return {
                    status: 'INVALID',
                    issues: [{
                        code: 'path-identity-mismatch',
                        field: 'revision',
                        documentPath: `${documentPath}/${pathMismatch.id}`,
                    }],
                };
            }
            const activations = activationDocs.map(item => item.data);
            if (activations.some(item => item.userId !== userId || item.planId !== planId
                || !Number.isSafeInteger(item.revision) || item.revision < 1
                || !/^[a-f0-9]{64}$/.test(item.contentHash)
                || !isValidDate(item.effectiveFrom)
                || typeof item.activatedAt !== 'string')) {
                return { status: 'INVALID', issues: [{ code: 'invalid-activation-history', documentPath }] };
            }
            return {
                status: 'AVAILABLE',
                data: activations.sort((left, right) => left.effectiveFrom.localeCompare(right.effectiveFrom) || left.revision - right.revision),
                revision: String(activations.length),
            };
        } catch (error: unknown) {
            return { status: 'UNAVAILABLE', operation: 'read external plan activation history', retryable: getErrorCode(error) !== 'permission-denied' };
        }
    }

    async getPlacementState(userId: string, planId: string, revision?: number): Promise<DataState<ExternalPlanPlacement>> {
        try {
            let usedLegacyPath = revision === undefined;
            let snapshot = revision === undefined
                ? await getDoc(this.legacyPlacementRef(userId, planId))
                : await getDoc(this.placementRef(userId, planId, revision));
            if (revision !== undefined && !snapshot.exists()) {
                usedLegacyPath = true;
                snapshot = await getDoc(this.legacyPlacementRef(userId, planId));
            }
            if (!snapshot.exists()) return { status: 'MISSING' };
            const documentPath = usedLegacyPath
                ? `users/${userId}/external_plans/${planId}/placement/current`
                : `users/${userId}/external_plans/${planId}/revisions/${revision}/placement/current`;
            // Checked before the schema so a corrupt document naming another owner is never
            // reported as ordinary, repairable corruption (#1172).
            if (placementClaimsOtherOwner(snapshot.data(), userId)) {
                return { status: 'INVALID', issues: [{ code: 'owner-mismatch', documentPath }] };
            }
            const parsed = validateExternalPlanPlacement(snapshot.data());
            if (!parsed.isValid || !parsed.data) {
                return {
                    status: 'INVALID',
                    issues: parsed.errors.map(error => ({
                        code: 'schema-validation-failed',
                        field: error.field,
                        documentPath,
                    })),
                };
            }
            if (parsed.data.userId !== userId) {
                return { status: 'INVALID', issues: [{ code: 'owner-mismatch', documentPath }] };
            }
            if (parsed.data.planId !== planId) {
                return { status: 'INVALID', issues: [{ code: 'path-identity-mismatch', field: 'planId', documentPath }] };
            }
            if (revision !== undefined && parsed.data.revision !== revision) {
                // A mismatched legacy overlay belongs to another revision and is therefore
                // simply not applicable. A mismatched revision-scoped document is corrupt
                // authority evidence and must fail closed rather than look absent.
                return usedLegacyPath
                    ? { status: 'MISSING' }
                    : { status: 'INVALID', issues: [{ code: 'path-identity-mismatch', field: 'revision', documentPath }] };
            }
            return { status: 'AVAILABLE', data: parsed.data, revision: parsed.data.updatedAt };
        } catch (error: unknown) {
            return { status: 'UNAVAILABLE', operation: 'read external plan placement', retryable: getErrorCode(error) !== 'permission-denied' };
        }
    }

    async getPlacementHistoryState(userId: string, planId: string, revision: number): Promise<DataState<PlacementEvent[]>> {
        const documentPath = `users/${userId}/external_plans/${planId}/revisions/${revision}/placement_history`;
        try {
            const docs: QueryDocumentSnapshot[] = [];
            let cursor: QueryDocumentSnapshot | undefined;
            for (;;) {
                const pageSize = Math.min(PLACEMENT_HISTORY_PAGE_SIZE, PLACEMENT_HISTORY_MAX_SCANNED_EVENTS - docs.length + 1);
                const page = await getDocs(query(collection(getDb(), documentPath),
                    orderBy(documentId(), 'asc'), ...(cursor ? [startAfter(cursor)] : []), limit(pageSize)));
                docs.push(...page.docs);
                if (docs.length > PLACEMENT_HISTORY_MAX_SCANNED_EVENTS) {
                    return { status: 'UNAVAILABLE', operation: PLACEMENT_HISTORY_TRUNCATED_OPERATION, retryable: false,
                        message: `Placement history exceeds the ${PLACEMENT_HISTORY_MAX_SCANNED_EVENTS}-event scan limit` };
                }
                if (page.docs.length < pageSize) break;
                cursor = page.docs.at(-1);
            }
            const events = docs.map(item => item.data() as PlacementEvent);
            if (events.some(event => !isValidPlacementEvent(event, userId, planId, revision))) {
                return { status: 'INVALID', issues: [{ code: 'invalid-placement-history', documentPath }] };
            }
            return { status: 'AVAILABLE', data: events, revision: String(events.length) };
        } catch (error: unknown) {
            return { status: 'UNAVAILABLE', operation: 'read external plan placement history', retryable: getErrorCode(error) !== 'permission-denied' };
        }
    }

    /** One history event by id; null when missing or malformed. */
    async getPlacementEvent(userId: string, planId: string, revision: number, eventId: string): Promise<PlacementEvent | null> {
        const snapshot = await getDoc(doc(getDb(), 'users', userId, 'external_plans', planId, 'revisions', String(revision), 'placement_history', eventId));
        const event = snapshot.exists() ? snapshot.data() as PlacementEvent : null;
        return event && isValidPlacementEvent(event, userId, planId, revision) ? event : null;
    }

    /** Metadata for the revision's current overlay, or null when there is none that applies. */
    async getPlacementMeta(userId: string, placement: ExternalPlanPlacement): Promise<PlacementMeta | null> {
        const snapshot = await getDoc(this.placementMetaRef(userId, placement.planId, placement.revision));
        return snapshot.exists() ? currentPlacementMeta(snapshot.data(), placement) : null;
    }

    /** Atomically retain each previous overlay alongside the new current read model. */
    async savePlacement(userId: string, placement: Omit<ExternalPlanPlacement, 'userId' | 'updatedAt'>,
        successors: PlacementEvent['successors'] = {}, options: PlacementSaveOptions = {}): Promise<ExternalPlanPlacement> {
        const now = new Date();
        validatedPlacement(userId, placement, now);
        const saved = await runTransaction(getDb(), async transaction => {
            const prior = await this.readPlacementPrior(transaction, userId, placement.planId, placement.revision);
            if (options.expectedUpdatedAt !== undefined
                && (prior.invalid || (prior.overlay?.updatedAt ?? null) !== options.expectedUpdatedAt)) {
                throw new PlacementChangedError();
            }
            await options.verify?.(transaction);
            const change = buildPlacementChange(userId, placement, successors, now, prior);
            this.stagePlacementChange(transaction, userId, change, prior, options);
            if (options.coach) stageCoachChange(transaction, userId, options.coach);
            return change.next;
        });
        if (options.coach) releaseRetainedReads();
        return saved;
    }

    /** Reads the overlay a placement write replaces (the revision-scoped doc, else the legacy one) and its metadata. */
    private async readPlacementPrior(transaction: Transaction, userId: string, planId: string, revision: number): Promise<PreviousOverlay> {
        const current = await transaction.get(this.placementRef(userId, planId, revision));
        const legacy = current.exists() ? null : await transaction.get(this.legacyPlacementRef(userId, planId));
        const source = current.exists() ? 'current' : legacy?.exists() ? 'legacy' : null;
        const previous = readPreviousOverlay(source, source === 'current' ? current.data() : legacy?.data(), userId, planId, revision);
        const meta = await transaction.get(this.placementMetaRef(userId, planId, revision));
        return { ...previous, hasMeta: meta.exists(), meta: meta.exists() ? currentPlacementMeta(meta.data(), previous.overlay) : null };
    }

    /**
     * Writes the overlay, its history event and, once anyone but the athlete has set a date,
     * the metadata describing it. Accounts that never use coaching or automatic shift get
     * exactly the documents and fields they always did.
     */
    private stagePlacementChange(transaction: Transaction, userId: string, change: PlacementChange, prior: PreviousOverlay,
        options: Pick<PlacementSaveOptions, 'origin' | 'coach' | 'autoShift' | 'setBy'>): void {
        const { next } = change;
        const origin: PlacementOrigin = options.coach ? 'coach' : options.origin ?? 'athlete';
        const eventRef = doc(collection(getDb(), 'users', userId, 'external_plans', next.planId,
            'revisions', String(next.revision), 'placement_history'));
        const event: PlacementEvent = origin === 'athlete' ? change.event
            : { ...change.event, origin, changedBy: options.coach?.coachUid ?? userId };
        transaction.set(this.placementRef(userId, next.planId, next.revision), next as unknown as DocumentData);
        transaction.set(eventRef, event as unknown as DocumentData);
        if (!prior.hasMeta && origin === 'athlete') return;
        const meta: PlacementMeta = {
            userId, planId: next.planId, revision: next.revision, placementUpdatedAt: next.updatedAt,
            setBy: options.setBy ?? nextSetBy(change.event.previous, next.assignments, prior.meta?.setBy ?? {}, origin),
            ...(origin === 'auto_shift' && options.autoShift ? { autoShift: { ...options.autoShift, eventId: eventRef.id } } : {}),
        };
        transaction.set(this.placementMetaRef(userId, next.planId, next.revision), meta as unknown as DocumentData);
    }

    private prepareNewPlacement(userId: string, plan: ImportResult['plan'], options: PlanImportOptions, now: Date): PlacementChange {
        const placement = { planId: plan.planId, revision: plan.revision, assignments: options.placement!.assignments };
        validatedPlacement(userId, placement, now);
        return buildPlacementChange(userId, placement, {}, now, { overlay: null });
    }

    /**
     * #1172: reads and prepares, inside the import transaction, the previous revision's
     * placement change for each session the new revision declares it replaces. Returns the
     * change to stage after all reads, null when nothing is declared, or the issues that
     * reject the import. An unreadable prior overlay rejects the import rather than being
     * overwritten (the athlete resets those moves first); so does one naming another owner.
     */
    private async prepareDeclaredSupersession(transaction: Transaction, userId: string, plan: ImportResult['plan'],
        previousPlan: AnyExternalTrainingPlan | null, now: Date): Promise<{ change: PlacementChange; prior: PreviousOverlay } | DataIssue[] | null> {
        const planPath = `users/${userId}/external_plans/${plan.planId}`;
        const issues = validateReplacementsAgainstPrevious(plan, previousPlan);
        if (issues.length > 0) {
            return issues.map(issue => ({ code: issue.code, field: issue.field,
                documentPath: previousPlan ? `${planPath}/revisions/${previousPlan.revision}` : planPath }));
        }
        const declarations = declaredSessionReplacements(plan);
        if (declarations.length === 0 || !previousPlan) return null;
        const placementPath = `${planPath}/revisions/${previousPlan.revision}/placement/current`;
        try {
            const prior = await this.readPlacementPrior(transaction, userId, plan.planId, previousPlan.revision);
            if (prior.invalid) return [{ code: 'replaced-placement-unreadable', documentPath: placementPath }];
            const context = await readReplacementContext(userId, plan, previousPlan, now);
            const superseded = supersedeDeclaredSessions(previousPlan, prior.overlay, declarations, plan.revision, context);
            if (!superseded.ok) return [{ code: superseded.code, field: superseded.field, documentPath: placementPath }];
            const placement = { planId: plan.planId, revision: previousPlan.revision, assignments: superseded.assignments };
            validatedPlacement(userId, placement, now);
            return { change: buildPlacementChange(userId, placement, superseded.successors, now, prior), prior };
        } catch (error: unknown) {
            if (!(error instanceof PlacementWriteError)) throw error;
            if (error.code === 'owner-mismatch') return [{ code: 'replaced-placement-owner-mismatch', documentPath: placementPath }];
            const declaration = declarations.find(item => item.replacesSessionId === error.sessionId) ?? declarations[0];
            return [{ code: 'replaced-session-successor-conflict', field: `sessions[${declaration.index}].replacesSessionId`, documentPath: placementPath }];
        }
    }

}

export const externalPlanService = new ExternalPlanService();

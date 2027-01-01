import { buildLedgerExport } from '../ledger/export/buildLedgerExport';
import type { BuildLedgerExportInput, LedgerExportRecords, PlanSessionContentInput, SourceKey, SourceReadInput } from '../ledger/export/inputs';
import type { LedgerExport, LedgerState } from '../ledger/export/schema';
import { LEDGER_PURPOSES } from '../ledger/export/schema';
import { PLACEMENT_FORWARD_DAYS, resolveWindow } from '../ledger/export/window';
import { worstState } from '../ledger/export/ledgerValue';
import { addDaysToLocalDateString } from '../utils/localDate';
import type { DataState } from '../engine/dataState';
import type { ExternalPlanSession } from '../engine/models';
import type { ExternalPlanSessionV2 } from '../sessions/externalPlanV2';
import type { ExternalPlanSessionV4 } from '../sessions/externalPlanV4';
import { flagEvaluationRepository } from './flagEvaluationPersistence';
import { recoverySnapshotService } from './recoverySnapshotService';
import { checkinService } from './checkinService';
import { activityService } from './activityService';
import { trainingSettingsService } from './trainingSettingsService';
import { preferencesService } from './preferencesService';
import { goalService } from './goalService';
import { fixedActivityService } from './fixedActivityService';
import { planBlockService } from './planBlockService';
import { anthropometryService } from './anthropometryService';
import { constraintService } from './constraintService';
import { scheduleWindowService } from './scheduleWindowService';
import { sessionResponseService } from './sessionResponseService';
import { competitionOutcomeService } from './competitionOutcomeService';
import { nutritionService } from '../nutrition/nutritionService';
import { intentBlockService } from './intentBlockService';
import { assessmentHistoryService } from './assessmentHistoryService';
import { assessmentBriefBindingsForGoals } from '../observations/contextBriefAssessments';
import { performedTrainingOccurrenceRepository } from '../training-occurrence/repository';
import { sessionExecutionService } from './sessionExecutionService';
import { externalPlanService } from './externalPlanService';
import { computeContentHash } from '../engine/externalPlanHash';
import { PLACEMENT_HISTORY_TRUNCATED_OPERATION } from '../ledger/placementHistory';
import { pinnedResolver, projectStructuredWork } from './ledgerStructuredWork';
import { readPlannedSchedule } from './ledgerPlannedSchedule';
import { choiceOverridesForExecution, hasLiveChoice } from './ledgerChoiceOverrides';

interface Read<T> { data: T; state: LedgerState; reason?: string }
function fromState<T>(result: DataState<T>, empty: T): Read<T> {
    return result.status === 'AVAILABLE' ? { data: result.data, state: 'measured' }
        : { data: empty, state: result.status === 'MISSING' ? 'missing' : result.status === 'INVALID' ? 'invalid' : 'unavailable' };
}
const measured = <T,>(data: T): Read<T> => ({ data, state: 'measured' });
export type LedgerExportRequest = Pick<BuildLedgerExportInput, 'asOfDate' | 'purpose' | 'window' | 'legacyEngine'> & { exportedAt?: string };

/** Maps the authored session fields the export carries; absent optional text stays absent. */
type StoredPlanSession = ExternalPlanSession | ExternalPlanSessionV2 | ExternalPlanSessionV4;

function toSessionContent(session: StoredPlanSession): PlanSessionContentInput {
    // v1 authors a `prescription`; v2+ author an executable `definition` with blocks of steps.
    const steps = 'prescription' in session ? session.prescription?.steps ?? []
        : (session.definition?.blocks ?? []).flatMap(block => block.steps);
    const notes = steps.map(step => step.notes).filter((note): note is string => !!note?.trim());
    const summary = 'prescription' in session ? session.prescription?.summary : session.definition?.summary;
    return {
        id: session.id,
        title: session.title,
        priority: session.priority,
        summary,
        ...(notes.length > 0 ? { stepNotes: notes } : {}),
        fallback: session.scaling?.fallback,
    };
}

/** User-initiated, read-only assembly. No default migration, reconciliation, or engine evaluation. */
export class LedgerExportService {
    async build(userId: string, request: LedgerExportRequest): Promise<LedgerExport> {
        if (!userId.trim() || userId.includes('/')) throw new Error('A user-scoped ledger export requires a user id');
        if (!LEDGER_PURPOSES.includes(request.purpose)) throw new Error('Unknown ledger export purpose');
        const window = resolveWindow(request.purpose, request.asOfDate, request.window);
        const through = addDaysToLocalDateString(window.endDate, 1);
        const checkinStart = [window.startDate, addDaysToLocalDateString(request.asOfDate, -28)].sort()[0];
        const upcomingEnd = addDaysToLocalDateString(request.asOfDate, 6);
        const exportedAt = request.exportedAt ?? new Date().toISOString();
        const records: LedgerExportRecords = {};
        const sources: Partial<Record<SourceKey, SourceReadInput>> = {};
        async function read<K extends keyof LedgerExportRecords>(key: SourceKey, recordKey: K,
            operation: () => Promise<Read<LedgerExportRecords[K]>>, empty: LedgerExportRecords[K]) {
            try {
                const result = await operation();
                records[recordKey] = result.data;
                sources[key] = { state: result.state, readAt: exportedAt, ...(result.reason ? { reason: result.reason } : {}) };
            } catch {
                records[recordKey] = empty;
                sources[key] = { state: 'unavailable', readAt: exportedAt, ...(key === 'flag_evaluations' ? { reason: 'read_failed' } : {}) };
            }
        }
        let assessmentBindings: ReturnType<typeof assessmentBriefBindingsForGoals> = { bindings: [], unsupportedCount: 0 };
        await Promise.all([
            read('flag_evaluations', 'flagEvaluations', async () => {
                const result = await flagEvaluationRepository.getInRangeState(userId, window.startDate, window.endDate);
                return { ...fromState(result, []), ...(result.status === 'INVALID' ? { reason: 'corrupt_record' } : result.status === 'UNAVAILABLE' ? { reason: result.operation === 'scan_limit_exceeded' ? 'scan_limit_exceeded' : 'read_failed' } : {}) };
            }, []),
            read('daily_recovery_snapshots', 'recovery', async () => fromState(await recoverySnapshotService.getRecoverySnapshotsInRangeState(userId, window.startDate, through), []), []),
            read('daily_subjective_checkins', 'checkins', async () => fromState(await checkinService.getCheckinsInRangeState(userId, checkinStart, through), []), []),
            read('activities', 'activities', async () => fromState(await activityService.getActivitiesInRange(userId, window.startDate, through), []), []),
            read('training_settings', 'trainingSettings', async () => fromState(await trainingSettingsService.peekTrainingSettingsState(userId), null), null),
            read('preferences', 'preferences', async () => fromState(await preferencesService.getPreferencesState(userId), null), null),
            read('goals', 'goals', async () => {
                const result = fromState(await goalService.getActiveGoalsState(userId), []);
                assessmentBindings = assessmentBriefBindingsForGoals(result.data);
                return result;
            }, []),
            read('fixed_activities', 'fixedActivities', async () => fromState(await fixedActivityService.getActivitiesInRangeState(userId, window.startDate, upcomingEnd), []), []),
            read('external_plan_schedule', 'plannedSessions', () => readPlannedSchedule(userId, request.asOfDate, request.purpose, exportedAt), []),
            read('plan_blocks', 'planBlocks', async () => fromState(await planBlockService.getBlocksInRangeState(userId, window.startDate, upcomingEnd), []), []),
            read('anthropometry_entries', 'anthropometry', async () => measured(await anthropometryService.getEntriesInRange(userId, window.startDate, window.endDate)), []),
            read('constraints', 'constraints', async () => measured(await constraintService.listConstraints(userId)), []),
            read('schedule_windows', 'scheduleWindows', async () => {
                const dates = Array.from({ length: 7 }, (_, i) => addDaysToLocalDateString(request.asOfDate, i));
                const results = await Promise.all(dates.map(async date => fromState(await scheduleWindowService.getWindowsForDateState(userId, date), [])));
                return { data: results.flatMap(r => r.data), state: worstState(results.map(r => r.state)) };
            }, []),
            read('session_responses', 'sessionResponses', async () => fromState(await sessionResponseService.getResponsesInRangeState(userId, window.startDate, through), []), []),
            read('nutrition_days', 'nutritionDays', async () => fromState(await nutritionService.getNutritionDaysState(userId, window.startDate, window.endDate), []), []),
            read('competition_outcomes', 'competitionOutcomes', async () => {
                const result = await competitionOutcomeService.listForLedger(userId, window.startDate, window.endDate);
                return { data: result.outcomes, state: result.truncated ? 'unavailable' : result.unreadableCount ? 'invalid' : 'measured' };
            }, []),
            read('intent_blocks', 'intentBlocks', async () => {
                const result = await intentBlockService.getActiveBlocksWithDiagnostics(userId, window.startDate, 20, upcomingEnd);
                return { data: result.blocks, state: result.truncated ? 'unavailable' : result.unreadableCount ? 'invalid' : 'measured' };
            }, []),
        ]);
        const assessmentState = worstState([sources.goals?.state ?? 'unavailable']);
        await read('metric_observations', 'metricObservations', async () => {
            const bindings = assessmentBindings;
            const result = await assessmentHistoryService.loadPlanningAssessmentSources(userId, bindings.bindings, window.endDate);
            records.assessmentAttempts = [...new Map(result.sources.flatMap(s => s.attempts).map(a => [a.id, a])).values()];
            const state = worstState([assessmentState, result.relevanceState !== 'available' || result.omittedCount > 0 || bindings.unsupportedCount > 0
                || result.sources.some(s => s.unavailable || s.truncated) ? 'unavailable'
                : result.sources.some(s => s.unreadableCount > 0) ? 'invalid' : 'measured']);
            sources.assessment_attempts = { state, readAt: exportedAt };
            return { data: result.sources.flatMap(s => s.observations.map(o => o.revision)), state };
        }, []);
        if (!sources.assessment_attempts) {
            sources.assessment_attempts = { state: 'unavailable', readAt: exportedAt };
            records.assessmentAttempts = [];
        }
        const [performed, executions] = await Promise.allSettled([
            performedTrainingOccurrenceRepository.queryActiveInDateWindow(userId, window.startDate, window.endDate),
            sessionExecutionService.getExecutionsInRange(userId, window.startDate, through),
        ]);
        const executionRows = executions.status === 'fulfilled' ? executions.value.executions : [];
        const executionMap = new Map(executionRows.map(row => [row.execution.executionId, row]));
        // Invalid records withhold only the occurrences they belong to (see `projectStructuredWork`).
        const executionsReadable = executions.status === 'fulfilled';
        const resolvePinned = pinnedResolver(userId);
        records.performedOccurrences = performed.status === 'fulfilled' ? await Promise.all(performed.value.map(async occurrence => ({
            ...occurrence, ...await projectStructuredWork(userId, occurrence.sourceRefs, executionMap, executionsReadable, resolvePinned,
                request.purpose !== 'morning'),
        }))) : [];
        // Phase 3B: in-session swaps and omissions, resolved against each run's pinned definition.
        if (executions.status === 'fulfilled') {
            records.choiceOverrides = (await Promise.all(executionRows.filter(hasLiveChoice).map(async row => {
                const pinned = await resolvePinned(row);
                try {
                    return choiceOverridesForExecution(row, pinned);
                } catch {
                    return choiceOverridesForExecution(row, { state: 'invalid' });
                }
            }))).flat();
        }
        sources.performed_training_occurrences = { state: performed.status === 'rejected' || executions.status === 'rejected' ? 'unavailable'
            : executions.value.invalidRecords > 0 ? 'invalid' : 'measured', readAt: exportedAt };
        await read('planned_to_performed', 'plannedToPerformed', async () => {
            if (performed.status !== 'fulfilled' || executions.status !== 'fulfilled') return { data: [], state: 'unavailable' };
            let missingExecution = false;
            const rows = performed.value.flatMap(occurrence => occurrence.sourceRefs.flatMap(ref => {
                if (ref.kind !== 'structured_execution') return [];
                const execution = executionMap.get(ref.executionId)?.execution;
                if (!execution) missingExecution = true;
                const source = execution?.sessionSource;
                if (!execution || source?.kind !== 'external_plan') return [];
                return [{ planId: source.planId, revision: source.revision, sessionId: source.sessionId, date: execution.date, performedOccurrenceId: occurrence.performedOccurrenceId }];
            }));
            return { data: rows, state: missingExecution ? 'unavailable' : sources.performed_training_occurrences!.state ?? 'unavailable' };
        }, []);
        const placementBounds = { from: window.startDate, to: addDaysToLocalDateString(window.endDate, PLACEMENT_FORWARD_DAYS[request.purpose]) };
        const verifiedPlans = await this.readPlans(userId, records, sources, exportedAt, placementBounds);
        const discarded: { planId: string; revision: number; sessionId: string }[] = [];
        records.plannedToPerformed = (records.plannedToPerformed ?? []).filter(link => {
            const verified = verifiedPlans.get(`${link.planId}@${link.revision}`);
            if (!verified) {
                sources.planned_to_performed!.state = worstState([sources.planned_to_performed!.state ?? 'measured',
                    sources.external_plan_revisions?.state === 'invalid' ? 'invalid' : 'unavailable']);
                discarded.push({ planId: link.planId, revision: link.revision, sessionId: link.sessionId });
                return false;
            }
            const occurrence = performed.status === 'fulfilled'
                ? performed.value.find(row => row.performedOccurrenceId === link.performedOccurrenceId) : undefined;
            const matching = occurrence?.sourceRefs.some(ref => {
                if (ref.kind !== 'structured_execution') return false;
                const source = executionMap.get(ref.executionId)?.execution.sessionSource;
                return source?.kind === 'external_plan' && source.planId === link.planId && source.revision === link.revision
                    && source.sessionId === link.sessionId && source.contentHash === verified.contentHash;
            });
            if (matching && verified.sessionIds.has(link.sessionId)) return true;
            sources.planned_to_performed!.state = worstState([sources.planned_to_performed!.state ?? 'measured', 'invalid']);
            discarded.push({ planId: link.planId, revision: link.revision, sessionId: link.sessionId });
            return false;
        });
        // Placement outcomes (Phase 3) need every execution of a plan session, matched by plan id,
        // revision, session id and the verified content hash -- never by title. An execution that
        // does not verify is evidence of unknown weight, so its placement cannot be called missed.
        if (executions.status === 'fulfilled') {
            records.planExecutions = executionRows.flatMap(({ execution }) => {
                const source = execution.sessionSource;
                if (source.kind !== 'external_plan') return [];
                const verified = verifiedPlans.get(`${source.planId}@${source.revision}`);
                if (!verified || verified.contentHash !== source.contentHash) {
                    discarded.push({ planId: source.planId, revision: source.revision, sessionId: source.sessionId });
                    return [];
                }
                return [{ planId: source.planId, revision: source.revision, sessionId: source.sessionId, state: execution.state }];
            });
        }
        records.unverifiedPlanEvidence = discarded;
        // Include the current identity only as redaction input, never as an exported field.
        const scopedRecords = { ...records, userId };
        return buildLedgerExport({ ...request, exportedAt, records: scopedRecords, sources });
    }

    private async readPlans(userId: string, records: LedgerExportRecords,
        sources: Partial<Record<SourceKey, SourceReadInput>>, readAt: string,
        placementBounds: { from: string; to: string }): Promise<Map<string, { contentHash: string; sessionIds: Set<string> }>> {
        const verified = new Map<string, { contentHash: string; sessionIds: Set<string> }>();
        records.planRevisions = [];
        records.placements = [];
        records.placementHistory = [];
        records.placementHistoryUnavailable = [];
        records.unverifiedPlanRevisions = [];
        let revisionState: LedgerState = 'measured';
        let placementState: LedgerState = 'measured';
        try {
            const ids = await externalPlanService.listPlanIds(userId);
            if (ids.status !== 'AVAILABLE') throw new Error('Plan list unavailable');
            // References from performed work also preserve older revision provenance.
            for (const planId of [...ids.data].sort()) {
                const header = await externalPlanService.getHeaderState(userId, planId);
                const activations = await externalPlanService.getActivationState(userId, planId);
                if (header.status !== 'AVAILABLE') {
                    const state = header.status === 'INVALID' ? 'invalid' : 'unavailable';
                    revisionState = worstState([revisionState, state]);
                    placementState = worstState([placementState, state]);
                    continue;
                }
                // An older revision placed only through the legacy overlay is read too, when that
                // placement falls inside the export's placement bounds (Phase 2b provenance).
                const legacy = await externalPlanService.getPlacementState(userId, planId);
                if (legacy.status === 'INVALID' || legacy.status === 'UNAVAILABLE') placementState = worstState([placementState, legacy.status === 'INVALID' ? 'invalid' : 'unavailable']);
                const placed = legacy.status === 'AVAILABLE' && legacy.data.assignments
                    .some(a => a.date >= placementBounds.from && a.date <= placementBounds.to) ? [legacy.data.revision] : [];
                const plannedRefs = new Set((records.plannedToPerformed ?? []).filter(r => r.planId === planId).map(r => r.revision));
                const refs = new Set([header.data.revision, ...plannedRefs,
                    ...(activations.status === 'AVAILABLE' ? activations.data.map(a => a.revision) : []), ...placed]);
                if (activations.status !== 'AVAILABLE') revisionState = worstState([revisionState, activations.status === 'INVALID' ? 'invalid' : 'unavailable']);
                for (const revision of [...refs].sort((a, b) => a - b)) {
                    const plan = await externalPlanService.getRevisionState(userId, planId, revision);
                    const placement = await externalPlanService.getPlacementState(userId, planId, revision);
                    const history = await externalPlanService.getPlacementHistoryState(userId, planId, revision);
                    if (history.status === 'AVAILABLE') records.placementHistory = [...records.placementHistory, ...history.data];
                    // A history beyond the bounded scan degrades only this revision (#1172).
                    else if (history.status === 'UNAVAILABLE' && history.operation === PLACEMENT_HISTORY_TRUNCATED_OPERATION) {
                        records.placementHistoryUnavailable = [...records.placementHistoryUnavailable, { planId, revision }];
                    } else placementState = worstState([placementState, history.status === 'INVALID' ? 'invalid' : 'unavailable']);
                    if (placement.status === 'AVAILABLE') records.placements = [...records.placements, placement.data];
                    else if (placement.status !== 'MISSING') placementState = worstState([placementState, placement.status === 'INVALID' ? 'invalid' : 'unavailable']);
                    if (plan.status !== 'AVAILABLE') { revisionState = worstState([revisionState, plan.status === 'INVALID' ? 'invalid' : 'unavailable']); continue; }
                    const activation = activations.status === 'AVAILABLE' ? activations.data.find(a => a.revision === revision) : undefined;
                    // An older revision placed only through the legacy overlay has no activation hash;
                    // degrade only that placement instead of failing the whole plan-revisions source (#1261).
                    if (activations.status === 'AVAILABLE' && !activation && revision !== header.data.revision && !plannedRefs.has(revision)) {
                        records.unverifiedPlanRevisions = [...records.unverifiedPlanRevisions, { planId, revision }];
                        continue;
                    }
                    const hash = revision === header.data.revision ? header.data.contentHash : activation?.contentHash;
                    const importedAt = revision === header.data.revision ? header.data.importedAt : activation?.activatedAt;
                    if (!hash || !importedAt || await computeContentHash(plan.data) !== hash) { revisionState = worstState([revisionState, 'invalid']); continue; }
                    verified.set(`${planId}@${revision}`, { contentHash: hash, sessionIds: new Set(plan.data.sessions.map(session => session.id)) });
                    records.planRevisions = [...records.planRevisions, { planId, revision, contentHash: hash, importedAt, schema: plan.data.schema, notes: plan.data.notes, sessions: (plan.data.sessions as readonly StoredPlanSession[]).map(toSessionContent) }];
                }
            }
        } catch { revisionState = 'unavailable'; placementState = 'unavailable'; }
        sources.external_plan_revisions = { state: revisionState, readAt };
        sources.external_plan_placements = { state: placementState, readAt };
        return verified;
    }
}
export const ledgerExportService = new LedgerExportService();

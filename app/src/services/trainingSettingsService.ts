import { doc, getDoc, runTransaction } from 'firebase/firestore';
import { getDb } from '../firebase';
import type { TrainingSettings, UserConstraint } from '../engine/models';
import type { DataState } from '../engine/dataState';
import { CURRENT_TRAINING_SETTINGS_SCHEMA_VERSION } from '../engine/trainingSettingsSchema';
import { constraintService } from './constraintService';
import { releaseRetainedReads } from './firestoreReadRetention';
import { stageCoachChange, type CoachWriteContext } from '../coaching/coachWrite';
import { AthleteProfileMissingError } from '../coaching/errors';
import { getErrorCode } from '../utils/errors';
import { isValidDate } from '../engine/validation';
import { parseTrainingSettings } from '../persistence/parsers/trainingSettings';
import { getLocalDateString } from '../utils/localDate';
import { canonicalizeSessionData } from '../sessions/sessionDefinitionHash';
export { parseTrainingSettings };

export type TrainingSettingsUpdate = {
    equipment?: Partial<TrainingSettings['equipment']>;
    guardrails?: Partial<TrainingSettings['guardrails']>;
    injuries?: TrainingSettings['injuries'];
    injuryEditIndex?: number;
    injuryRestore?: boolean;
    injuryExpected?: TrainingSettings['injuries'];
    injuryHistoryExpected?: TrainingSettings['injuryHistory'];
    defaults?: Partial<TrainingSettings['defaults']>;
    preferences?: Partial<TrainingSettings['preferences']>;
    migration?: Partial<TrainingSettings['migration']>;
};

const COLLECTION = 'trainingSettings';
const DOCUMENT = 'profile';

function timestamp(): string {
    return new Date().toISOString();
}

export function createDefaultTrainingSettings(userId: string, now = timestamp()): TrainingSettings {
    return {
        userId,
        schemaVersion: CURRENT_TRAINING_SETTINGS_SCHEMA_VERSION,
        equipment: { free_weights: false, cable_machine: false, treadmill: false, indoor_bike: false, pullup_bar: false, outdoor_bike: false, swim_access: false },
        guardrails: { avoid_high_impact: false, avoid_heavy_lower_body: false, avoid_overhead_pressing: false, avoid_heavy_spinal_loading: false },
        injuries: [],
        defaults: { weekdayMaxMinutes: null, weekendMaxMinutes: null, environment: 'either' },
        preferences: { preferActiveRecovery: false },
        migration: { legacyReviewed: true, migratedAt: null },
        createdAt: now,
        updatedAt: now,
    };
}

/** Converts only unambiguous legacy data. The legacy boolean toggles are intentionally
 * not inferred because the old UI changed isActive while the engine read value. */
export function migrateLegacyConstraints(userId: string, constraints: UserConstraint[], now = timestamp()): TrainingSettings {
    const result = createDefaultTrainingSettings(userId, now);
    if (constraints.length === 0) return result;

    const active = new Set(constraints.filter(c => c.isActive).map(c => c.key));
    const candidateLimits: number[] = [];
    const maxTime = constraints.find(c => c.key === 'max_time_minutes' && c.isActive && typeof c.value === 'number');
    if (typeof maxTime?.value === 'number') candidateLimits.push(maxTime.value);
    if (active.has('max_45_min_weekday')) candidateLimits.push(45);
    if (active.has('max_60_min_weekday')) candidateLimits.push(60);
    if (candidateLimits.length > 0) result.defaults.weekdayMaxMinutes = Math.min(...candidateLimits);

    result.preferences.preferActiveRecovery = active.has('prefer_active_recovery');
    result.migration = { legacyReviewed: false, migratedAt: now };
    return result;
}

/** The stored settings cannot be parsed, so nothing can be saved until they are reset. */
export class UnreadableSettingsError extends Error {
    constructor() {
        super('Training settings are invalid. Please review and save them again.');
        this.name = 'UnreadableSettingsError';
    }
}

const RECOVERABLE_SECTIONS = ['equipment', 'guardrails', 'injuries', 'injuryHistory', 'defaults', 'preferences', 'migration', 'recoveryBootstrapDate'] as const;

/** Default settings with every stored section that can still be read put back. */
export function recoverSettings(userId: string, raw: Record<string, unknown>, now = timestamp()): Record<string, unknown> {
    const defaults: Record<string, unknown> = { ...createDefaultTrainingSettings(userId, now), ...(raw.createdAt === undefined ? {} : { createdAt: raw.createdAt }) };
    const readable = (kept: Record<string, unknown>, section: string, value: unknown) => {
        const next = { ...kept, [section]: value };
        return value !== undefined && parseTrainingSettings(next, userId) ? next : null;
    };
    return RECOVERABLE_SECTIONS.reduce((kept, section) => {
        const stored = raw[section];
        const whole = readable(kept, section, stored);
        if (whole || !Array.isArray(stored)) return whole ?? kept;
        // One bad injury must not take the valid ones, which are limits on training, with it.
        return stored.reduce<Record<string, unknown>>((rest, entry) =>
            readable(rest, section, [...(rest[section] as unknown[] | undefined ?? []), entry]) ?? rest, { ...kept, [section]: [] });
    }, defaults);
}

export function mergeSettings(
    current: TrainingSettings,
    update: TrainingSettingsUpdate,
    today = getLocalDateString(),
    createInjuryId: () => string = () => `injury-${crypto.randomUUID()}`,
): TrainingSettings {
    const previous = current.injuries ?? [];
    if ((update.injuryExpected && !valuesEqual(previous, update.injuryExpected))
        || (update.injuryHistoryExpected && !valuesEqual(current.injuryHistory ?? [], update.injuryHistoryExpected))) {
        throw new Error('Injuries changed since they were loaded');
    }
    let injuries = previous;
    let injuryHistory = current.injuryHistory;
    if (update.injuries !== undefined) {
        const remaining = previous.map((injury, index) => ({ injury, index }));
        const matched = new Array<NonNullable<TrainingSettings['injuries']>[number] | undefined>(update.injuries.length);
        const stripMeta = (injury: NonNullable<TrainingSettings['injuries']>[number]) => {
            const fields = { ...injury };
            delete fields.id;
            delete fields.createdAt;
            delete fields.resolvedAt;
            return fields;
        };
        const mergeMatched = (
            injury: NonNullable<TrainingSettings['injuries']>[number],
            old: NonNullable<TrainingSettings['injuries']>[number],
        ) => {
            // Backfill an id onto pre-#1261 rows on their first non-Undo write, so later edits keep one export id.
            const id = old.id ?? injury.id ?? (update.injuryRestore ? undefined : createInjuryId());
            return {
                ...stripMeta(injury),
                ...(id !== undefined ? { id } : {}),
                ...(old.createdAt ? { createdAt: old.createdAt } : {}),
            };
        };

        // Pass 1: claim all explicit id matches first so index/value heuristics never steal another id's row.
        update.injuries.forEach((injury, index) => {
            if (injury.id === undefined) return;
            const byId = remaining.findIndex(item => item.injury.id === injury.id);
            if (byId >= 0) {
                const [old] = remaining.splice(byId, 1);
                matched[index] = mergeMatched(injury, old.injury);
            }
        });

        // Pass 2: resolve remaining entries by edit index, value equality, history restore, or new id.
        injuries = update.injuries.map((injury, index) => {
            const alreadyMatched = matched[index];
            if (alreadyMatched) return alreadyMatched;
            const byEditIndex = remaining.findIndex(item => item.index === update.injuryEditIndex && index === update.injuryEditIndex);
            // An id-less incoming row (a legacy Undo snapshot) still matches a stored row whose id was
            // backfilled after that snapshot was taken; mergeMatched then keeps the stored id.
            const comparable = (stored: NonNullable<TrainingSettings['injuries']>[number]) => {
                if (injury.id !== undefined) return stored;
                const withoutId = { ...stored };
                delete withoutId.id;
                return withoutId;
            };
            const selected = byEditIndex >= 0 ? byEditIndex
                : remaining.findIndex(item => valuesEqual(comparable(item.injury), injury));
            if (selected >= 0) {
                const [old] = remaining.splice(selected, 1);
                return mergeMatched(injury, old.injury);
            }
            const fields = stripMeta(injury);
            if (update.injuryRestore && injuryHistory) {
                const byHistoryId = injury.id !== undefined ? injuryHistory.findLastIndex(item => item.id === injury.id) : -1;
                const historyIndex = byHistoryId >= 0 ? byHistoryId : injuryHistory.findLastIndex(item => {
                    const original = { ...item };
                    delete original.resolvedAt;
                    return valuesEqual(original, injury);
                });
                const restored = historyIndex >= 0 ? injuryHistory[historyIndex] : undefined;
                if (historyIndex >= 0) injuryHistory = injuryHistory.filter((_, i) => i !== historyIndex);
                const id = restored?.id ?? injury.id;
                const createdAt = injury.createdAt ?? restored?.createdAt;
                return {
                    ...fields,
                    ...(id !== undefined ? { id } : {}),
                    ...(createdAt ? { createdAt } : {}),
                };
            }
            const id = injury.id ?? (update.injuryRestore ? undefined : createInjuryId());
            return {
                ...fields,
                ...(id !== undefined ? { id } : {}),
                ...(update.injuryRestore ? (injury.createdAt ? { createdAt: injury.createdAt } : {}) : { createdAt: today }),
            };
        });
        if (remaining.length && !update.injuryRestore) injuryHistory = [...(injuryHistory ?? []), ...remaining.map(({ injury }) => ({ ...injury, resolvedAt: today }))];
    }

    const next: TrainingSettings = {
        ...current,
        schemaVersion: CURRENT_TRAINING_SETTINGS_SCHEMA_VERSION,
        equipment: { ...current.equipment, ...update.equipment },
        guardrails: { ...current.guardrails, ...update.guardrails },
        injuries,
        ...(injuryHistory !== undefined ? { injuryHistory } : {}),
        defaults: { ...current.defaults, ...update.defaults },
        preferences: { ...current.preferences, ...update.preferences },
        migration: { ...current.migration, ...update.migration },
        ...(current.recoveryBootstrapDate !== undefined ? { recoveryBootstrapDate: current.recoveryBootstrapDate } : {}),
        updatedAt: timestamp(),
    };
    if (!parseTrainingSettings(next, current.userId)) throw new Error('Invalid training settings update');
    return next;
}

/** Key-order insensitive: Firestore does not preserve map key insertion order on read. */
function valuesEqual(left: unknown, right: unknown): boolean {
    return JSON.stringify(canonicalizeSessionData(left)) === JSON.stringify(canonicalizeSessionData(right));
}

function buildPartialRevert<T extends object>(previous: T, update: Partial<T>): Partial<T> | null {
    const revert: Partial<T> = {};
    for (const key of Object.keys(update) as Array<keyof T>) {
        if (!valuesEqual(previous[key], update[key])) {
            revert[key] = previous[key];
        }
    }
    return Object.keys(revert).length > 0 ? revert : null;
}

/**
 * Builds the smallest update that restores the values touched by `update` to
 * their state in `previous`. Keeping the inverse patch field-scoped prevents
 * Undo from overwriting unrelated settings saved after the destructive action.
 * Returns `null` when the requested update would not change anything. Pure: no
 * Firestore IO.
 */
export function buildRevertUpdate(previous: TrainingSettings, update: TrainingSettingsUpdate): TrainingSettingsUpdate | null {
    const revert: TrainingSettingsUpdate = {};

    if (update.equipment) {
        const equipment = buildPartialRevert(previous.equipment, update.equipment);
        if (equipment) revert.equipment = equipment;
    }
    if (update.guardrails) {
        const guardrails = buildPartialRevert(previous.guardrails, update.guardrails);
        if (guardrails) revert.guardrails = guardrails;
    }
    if (update.injuries !== undefined && !valuesEqual(previous.injuries ?? [], update.injuries)) {
        revert.injuries = [...(previous.injuries ?? [])];
        revert.injuryRestore = true;
        if (update.injuryEditIndex !== undefined) revert.injuryEditIndex = update.injuryEditIndex;
    }
    if (update.defaults) {
        const defaults = buildPartialRevert(previous.defaults, update.defaults);
        if (defaults) revert.defaults = defaults;
    }
    if (update.preferences) {
        const preferences = buildPartialRevert(previous.preferences, update.preferences);
        if (preferences) revert.preferences = preferences;
    }
    if (update.migration) {
        const migration = buildPartialRevert(previous.migration, update.migration);
        if (migration) revert.migration = migration;
    }

    return Object.keys(revert).length > 0 ? revert : null;
}

/** The only fields the rules let a coach change; listing them keeps the rest untouched. */
function coachEditableFields(settings: TrainingSettings) {
    return {
        schemaVersion: settings.schemaVersion,
        equipment: settings.equipment,
        guardrails: settings.guardrails,
        injuries: settings.injuries ?? [],
        ...(settings.injuryHistory !== undefined ? { injuryHistory: settings.injuryHistory } : {}),
        defaults: settings.defaults,
        updatedAt: settings.updatedAt,
    };
}

export class TrainingSettingsService {
    private readonly inFlightMigrations = new Map<string, Promise<DataState<TrainingSettings>>>();

    private ref(userId: string) {
        return doc(getDb(), 'users', userId, COLLECTION, DOCUMENT);
    }

    /** Strictly read-only: a missing profile is reported `MISSING` rather than migrated
     * into existence. Callers that merely *observe* settings must use this, so that
     * looking at data cannot create it. `getTrainingSettingsState` layers the documented
     * first-run migration on top. */
    async peekTrainingSettingsState(userId: string): Promise<DataState<TrainingSettings>> {
        try {
            const snapshot = await getDoc(this.ref(userId));
            if (!snapshot.exists()) return { status: 'MISSING' };
            const parsed = parseTrainingSettings(snapshot.data(), userId);
            if (!parsed) {
                return { status: 'INVALID', issues: [{ code: 'schema-validation-failed', documentPath: `users/${userId}/${COLLECTION}/${DOCUMENT}` }] };
            }
            return { status: 'AVAILABLE', data: parsed, revision: parsed.updatedAt };
        } catch (error: unknown) {
            return {
                status: 'UNAVAILABLE',
                operation: 'read training settings',
                retryable: getErrorCode(error) !== 'permission-denied',
            };
        }
    }

    private async migrateMissingTrainingSettings(userId: string): Promise<DataState<TrainingSettings>> {
        // A missing settings profile is the documented first-run migration path,
        // not an unavailable source. Re-reading inside a transaction makes initialization
        // first-writer-wins so concurrent sign-in readers (e.g. AuthContext initialization
        // and DecisionComposer) never attempt an update with a mismatched createdAt timestamp
        // or clobber a concurrently committed profile.
        const legacy = await constraintService.listConstraints(userId);
        const ref = this.ref(userId);
        return runTransaction(getDb(), async transaction => {
            const snapshot = await transaction.get(ref);
            if (snapshot.exists()) {
                const parsed = parseTrainingSettings(snapshot.data(), userId);
                if (!parsed) {
                    return {
                        status: 'INVALID' as const,
                        issues: [{ code: 'schema-validation-failed', documentPath: `users/${userId}/${COLLECTION}/${DOCUMENT}` }],
                    };
                }
                return { status: 'AVAILABLE' as const, data: parsed, revision: parsed.updatedAt };
            }

            const migrated = migrateLegacyConstraints(userId, legacy);
            transaction.set(ref, migrated);
            return { status: 'AVAILABLE' as const, data: migrated, revision: migrated.updatedAt };
        });
    }

    async getTrainingSettingsState(userId: string): Promise<DataState<TrainingSettings>> {
        try {
            const existing = await this.peekTrainingSettingsState(userId);
            if (existing.status !== 'MISSING') return existing;

            const existingInFlight = this.inFlightMigrations.get(userId);
            if (existingInFlight) return await existingInFlight;

            const migrationPromise = this.migrateMissingTrainingSettings(userId);
            this.inFlightMigrations.set(userId, migrationPromise);
            try {
                return await migrationPromise;
            } finally {
                if (this.inFlightMigrations.get(userId) === migrationPromise) {
                    this.inFlightMigrations.delete(userId);
                }
            }
        } catch (error: unknown) {
            return {
                status: 'UNAVAILABLE',
                operation: 'read training settings',
                retryable: getErrorCode(error) !== 'permission-denied',
            };
        }
    }

    async getTrainingSettings(userId: string): Promise<TrainingSettings> {
        const state = await this.getTrainingSettingsState(userId);
        if (state.status === 'AVAILABLE') return state.data;
        if (state.status === 'INVALID') throw new UnreadableSettingsError();
        throw new Error('Training settings are temporarily unavailable. Please retry.');
    }

    /** Replaces only the sections that cannot be read. Readable settings are left untouched. */
    async resetUnreadableSettings(userId: string): Promise<void> {
        const ref = this.ref(userId);
        await runTransaction(getDb(), async transaction => {
            const snapshot = await transaction.get(ref);
            if (!snapshot.exists() || parseTrainingSettings(snapshot.data(), userId)) return;
            transaction.set(ref, recoverSettings(userId, snapshot.data()));
        });
        releaseRetainedReads();
    }

    async updateTrainingSettings(userId: string, update: TrainingSettingsUpdate, context?: CoachWriteContext): Promise<TrainingSettings> {
        if (context && (update.preferences || update.migration)) {
            throw new Error('A coach can only change the training setup');
        }
        const ref = this.ref(userId);
        const result = await runTransaction(getDb(), async transaction => {
            const snapshot = await transaction.get(ref);
            let current: TrainingSettings;
            if (!snapshot.exists()) {
                if (context) throw new AthleteProfileMissingError();
                const legacy = await constraintService.listConstraints(userId);
                current = migrateLegacyConstraints(userId, legacy);
            } else {
                const parsed = parseTrainingSettings(snapshot.data(), userId);
                if (!parsed) {
                    throw new UnreadableSettingsError();
                }
                current = parsed;
            }

            const updated = mergeSettings(current, update);
            if (context) {
                transaction.update(ref, coachEditableFields(updated));
                stageCoachChange(transaction, userId, context);
            } else {
                transaction.set(ref, updated);
            }
            return updated;
        });
        if (context) releaseRetainedReads();
        return result;
    }

    /**
     * Reads existing recovery-policy bootstrap date B or initializes it once to `asOfDate`.
     * The transaction re-reads the latest profile and makes initialization first-writer-wins,
     * so two devices/sessions cannot race and slide the durable epoch (ADR-0038 Work D).
     * Missing profile migration/creation is also handled within the transaction so a delayed
     * initial migration write cannot clobber a committed bootstrap epoch.
     */
    async ensureRecoveryBootstrapDate(userId: string, asOfDate: string): Promise<string> {
        if (!isValidDate(asOfDate)) {
            throw new Error('Cannot initialize recovery bootstrap date: asOfDate is invalid.');
        }

        const ref = this.ref(userId);

        return runTransaction(getDb(), async transaction => {
            const snapshot = await transaction.get(ref);
            let current: TrainingSettings;

            if (!snapshot.exists()) {
                const legacy = await constraintService.listConstraints(userId);
                current = migrateLegacyConstraints(userId, legacy);
            } else {
                const parsed = parseTrainingSettings(snapshot.data(), userId);
                if (!parsed) {
                    throw new UnreadableSettingsError();
                }
                current = parsed;
            }

            if (current.recoveryBootstrapDate) {
                return current.recoveryBootstrapDate;
            }

            const updated: TrainingSettings = {
                ...current,
                recoveryBootstrapDate: asOfDate,
                updatedAt: timestamp(),
            };
            transaction.set(ref, updated);
            return asOfDate;
        });
    }
}

export const trainingSettingsService = new TrainingSettingsService();

/**
 * This module validates *untyped external input* (raw Firestore documents / client
 * payloads) before it becomes a typed model — the point of these functions is that the
 * shape of `raw` is not yet known or trusted. `any` is used deliberately here rather than
 * `unknown` so the runtime checks below (`.includes()`, `.trim()`, `Number.isInteger()`,
 * nested `raw.availability.*` access, etc.) don't require a cast at every access; each
 * field is still validated at runtime before being written into a typed model. Do not use
 * `any` this way outside of a validation/parsing boundary like this one.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { PLACEMENT_REASON_CODES, PLACEMENT_REASON_NOTE_MAX } from '../ledger/models';
import { isValidDevelopmentTrace } from './developmentAuthority';
import { isValidSeasonTrace } from './seasonSupport';
import type {
    DailySubjectiveCheckin,
    DailyRecommendation,
    UserGoal,
    UserConstraint,
    UserPreferences,
    GoalCategory,
    GoalDomain,
    GoalStatus,
    UserEvent,
    EventTiming,
    EventTaperSpec,
    ConstraintType,
    ConstraintSeverity,
    ConstraintCategory,
    RecoveryStyle,
    TimeOfDay,
    ExplanationVerbosity,
    FixedActivity,
    WorkoutStimulusProfile,
    WorkoutCostProfile,
    TrainingEnvironment,
    BodyRegion,
    RegionTissueResponse,
    TissueResponseLevel,
    OccupationalLoadBaseline,
    AuthoredPlanBlock,
    ScheduleOverlay,
    ScheduleOverlayCategory,
    ScheduleOverlaySport,
    TrainingIntentProfile,
    PlanningMode,
    TrainingPriority,
    AthleticCapabilityKey,
    EquipmentKey,
    ObjectiveKey,
    ExternalTrainingPlan,
    ExternalSessionModality,
    ExternalSessionIntensity,
    ExternalSessionPriority,
    ExternalPlacementFlexibility,
    ExternalIfMissed,
    ExternalWeekday,
    ExternalPlanPlacement,
    ExternalPlacementStatus,
    DecisionJournalEntry,
    ShadowVerdict,
    PhysicalWorkCheckin,
    PhysicalWorkDuration,
    PhysicalWorkIntensity,
    PhysicalWorkLoadArea,
    NutritionTrackingAdherence,
} from './models';
import { EXTERNAL_PLAN_SCHEMA, NUTRITION_TRACKING_ADHERENCE_LEVELS, SHADOW_VERDICTS } from './models';
import { validateEventTiming, BODY_REGIONS, TISSUE_LEVELS } from './models';
import { deriveGoalCategory } from './periodization';
import { EVENT_PRESETS } from './eventPresets';
import { getLocalDateString } from '../utils/localDate';
import type { GoalPerformanceTarget } from '../derived/assessments/performanceTargetPolicy';
import type { SessionReferenceBinding, SessionSourceRef } from '../sessions/models';
import { isKnownIdentityReasonCode } from '../contracts/identityReasonCodes';

// --- Validation Result Types ---

export interface ValidationError {
    field: string;
    message: string;
    value?: any;
}

export interface ValidationResult<T = any> {
    isValid: boolean;
    data?: T;
    errors: ValidationError[];
}

// --- Helper Functions ---

export function isValidDate(date: string): boolean {
    const regex = /^\d{4}-\d{2}-\d{2}$/;
    if (!regex.test(date)) return false;
    const [year, month, day] = date.split('-').map(Number);
    const parsed = new Date(Date.UTC(year, month - 1, day));
    return parsed.getUTCFullYear() === year
        && parsed.getUTCMonth() === month - 1
        && parsed.getUTCDate() === day;
}

function isInRange(value: number, min: number, max: number): boolean {
    return typeof value === 'number' && value >= min && value <= max;
}

function normalizeEmptyToNull(value: any): any {
    if (value === '' || value === undefined || value === null) {
        return null;
    }
    if (typeof value === 'string' && value.trim() === '') {
        return null;
    }
    return value;
}

// --- Daily Subjective Check-in Validation ---

function isValidTissueLevel(value: unknown): value is TissueResponseLevel {
    return typeof value === 'string' && (TISSUE_LEVELS as readonly string[]).includes(value);
}

/** Validates and rebuilds the optional per-region tissue-response map (Phase 5.4).
 *  Unknown region keys or malformed entries are reported as errors rather than silently
 *  dropped -- a client that gets this shape wrong is exactly the case validation exists
 *  to catch, same as every other field here. */
function validateTissueResponses(raw: any, errors: ValidationError[]): Partial<Record<BodyRegion, RegionTissueResponse>> | undefined {
    if (raw === undefined || raw === null) return undefined;
    if (typeof raw !== 'object' || Array.isArray(raw)) {
        errors.push({ field: 'tissueResponses', message: 'tissueResponses must be an object keyed by body region' });
        return undefined;
    }

    const result: Partial<Record<BodyRegion, RegionTissueResponse>> = {};
    for (const key of Object.keys(raw)) {
        if (!(BODY_REGIONS as readonly string[]).includes(key)) {
            errors.push({ field: 'tissueResponses', message: `tissueResponses has unrecognized region '${key}'` });
            continue;
        }
        const region = key as BodyRegion;
        const entry = raw[key];
        if (!entry || typeof entry !== 'object') {
            errors.push({ field: `tissueResponses.${region}`, message: 'Each region entry must be an object' });
            continue;
        }
        if (entry.region !== undefined && entry.region !== region) {
            errors.push({ field: `tissueResponses.${region}.region`, message: `region must match the containing key '${region}', got '${entry.region}'` });
            continue;
        }
        if (!isValidTissueLevel(entry.morningState)) {
            errors.push({ field: `tissueResponses.${region}.morningState`, message: `morningState must be one of: ${TISSUE_LEVELS.join(', ')}` });
            continue;
        }
        const optionalFields: (keyof RegionTissueResponse)[] = ['painDuringTraining', 'afterTrainingState', 'nextMorningReaction'];
        let hasInvalidOptional = false;
        for (const field of optionalFields) {
            if (entry[field] !== undefined && entry[field] !== null && !isValidTissueLevel(entry[field])) {
                errors.push({ field: `tissueResponses.${region}.${field}`, message: `${field} must be one of: ${TISSUE_LEVELS.join(', ')}` });
                hasInvalidOptional = true;
            }
        }
        if (hasInvalidOptional) continue;

        let sourceSessionRef: RegionTissueResponse['sourceSessionRef'] = undefined;
        if (entry.sourceSessionRef && typeof entry.sourceSessionRef === 'object') {
            const { kind, id, date } = entry.sourceSessionRef;
            if ((kind === 'strength' || kind === 'execution') && typeof id === 'string' && typeof date === 'string') {
                sourceSessionRef = { kind, id, date };
            }
        }

        result[region] = {
            region,
            morningState: entry.morningState,
            ...(isValidTissueLevel(entry.painDuringTraining) ? { painDuringTraining: entry.painDuringTraining } : {}),
            ...(isValidTissueLevel(entry.afterTrainingState) ? { afterTrainingState: entry.afterTrainingState } : {}),
            ...(isValidTissueLevel(entry.nextMorningReaction) ? { nextMorningReaction: entry.nextMorningReaction } : {}),
            ...(sourceSessionRef ? { sourceSessionRef } : {}),
        };
    }
    return result;
}

export const PHYSICAL_WORK_DURATIONS: readonly PhysicalWorkDuration[] = ['short', 'medium', 'extended'];
export const PHYSICAL_WORK_INTENSITIES: readonly PhysicalWorkIntensity[] = ['moderate', 'hard', 'exhausting'];
export const PHYSICAL_WORK_LOAD_AREAS: readonly PhysicalWorkLoadArea[] = [
    'grip_forearms',
    'upper_body',
    'lower_back_spine',
    'legs_carrying',
];
export const PHYSICAL_WORK_NOTES_MAX_CHARS = 200;
const OCCUPATIONAL_BASELINE_SOURCES = ['user_authored', 'history_inferred', 'unknown'] as const;

function validateOccupationalBaseline(raw: any, errors: ValidationError[]): OccupationalLoadBaseline | undefined {
    if (raw === undefined || raw === null) return undefined;
    if (typeof raw !== 'object' || Array.isArray(raw)) {
        errors.push({ field: 'occupationalBaseline', message: 'occupationalBaseline must be an object' });
        return undefined;
    }
    if (!PHYSICAL_WORK_DURATIONS.includes(raw.typicalDuration)) errors.push({ field: 'occupationalBaseline.typicalDuration', message: 'Invalid typical duration' });
    if (!PHYSICAL_WORK_INTENSITIES.includes(raw.typicalIntensity)) errors.push({ field: 'occupationalBaseline.typicalIntensity', message: 'Invalid typical intensity' });
    if (!Array.isArray(raw.typicalLoadAreas) || raw.typicalLoadAreas.length === 0 || raw.typicalLoadAreas.some((area: unknown) => !PHYSICAL_WORK_LOAD_AREAS.includes(area as PhysicalWorkLoadArea))) {
        errors.push({ field: 'occupationalBaseline.typicalLoadAreas', message: 'Typical load areas must be a non-empty recognized array' });
    }
    if (!OCCUPATIONAL_BASELINE_SOURCES.includes(raw.source)) errors.push({ field: 'occupationalBaseline.source', message: 'Invalid baseline source' });
    if (typeof raw.confidence !== 'number' || !Number.isFinite(raw.confidence) || raw.confidence < 0 || raw.confidence > 1) errors.push({ field: 'occupationalBaseline.confidence', message: 'Confidence must be in [0, 1]' });
    if (errors.some(e => e.field.startsWith('occupationalBaseline'))) return undefined;
    return { typicalDuration: raw.typicalDuration, typicalIntensity: raw.typicalIntensity, typicalLoadAreas: Array.from(new Set(raw.typicalLoadAreas)), source: raw.source, confidence: raw.confidence };
}

/**
 * Validates untyped physical work / manual labor payload from morning check-in.
 * When performed is true, requires duration, intensity, and non-empty loadAreas.
 */
function validatePhysicalWork(raw: any, errors: ValidationError[]): PhysicalWorkCheckin | undefined {
    if (raw === undefined || raw === null) return undefined;
    if (typeof raw !== 'object' || Array.isArray(raw)) {
        errors.push({ field: 'physicalWork', message: 'physicalWork must be an object' });
        return undefined;
    }
    if (typeof raw.performed !== 'boolean') {
        errors.push({ field: 'physicalWork.performed', message: 'performed must be a boolean', value: raw.performed });
    }

    if (raw.performed === true) {
        if (raw.duration === undefined || raw.duration === null) {
            errors.push({ field: 'physicalWork.duration', message: 'duration is required when performed is true' });
        } else if (typeof raw.duration !== 'string' || !PHYSICAL_WORK_DURATIONS.includes(raw.duration as PhysicalWorkDuration)) {
            errors.push({ field: 'physicalWork.duration', message: `duration must be one of: ${PHYSICAL_WORK_DURATIONS.join(', ')}`, value: raw.duration });
        }

        if (raw.intensity === undefined || raw.intensity === null) {
            errors.push({ field: 'physicalWork.intensity', message: 'intensity is required when performed is true' });
        } else if (typeof raw.intensity !== 'string' || !PHYSICAL_WORK_INTENSITIES.includes(raw.intensity as PhysicalWorkIntensity)) {
            errors.push({ field: 'physicalWork.intensity', message: `intensity must be one of: ${PHYSICAL_WORK_INTENSITIES.join(', ')}`, value: raw.intensity });
        }

        if (raw.loadAreas === undefined || raw.loadAreas === null) {
            errors.push({ field: 'physicalWork.loadAreas', message: 'loadAreas is required when performed is true' });
        } else if (!Array.isArray(raw.loadAreas) || raw.loadAreas.length === 0) {
            errors.push({ field: 'physicalWork.loadAreas', message: 'loadAreas must be a non-empty array', value: raw.loadAreas });
        } else {
            for (const area of raw.loadAreas) {
                if (typeof area !== 'string' || !PHYSICAL_WORK_LOAD_AREAS.includes(area as PhysicalWorkLoadArea)) {
                    errors.push({ field: 'physicalWork.loadAreas', message: `loadAreas contains unrecognized area: ${area}`, value: area });
                }
            }
        }
    } else {
        if (raw.duration !== undefined && raw.duration !== null) {
            if (typeof raw.duration !== 'string' || !PHYSICAL_WORK_DURATIONS.includes(raw.duration as PhysicalWorkDuration)) {
                errors.push({ field: 'physicalWork.duration', message: `duration must be one of: ${PHYSICAL_WORK_DURATIONS.join(', ')}`, value: raw.duration });
            }
        }
        if (raw.intensity !== undefined && raw.intensity !== null) {
            if (typeof raw.intensity !== 'string' || !PHYSICAL_WORK_INTENSITIES.includes(raw.intensity as PhysicalWorkIntensity)) {
                errors.push({ field: 'physicalWork.intensity', message: `intensity must be one of: ${PHYSICAL_WORK_INTENSITIES.join(', ')}`, value: raw.intensity });
            }
        }
        if (raw.loadAreas !== undefined && raw.loadAreas !== null) {
            if (!Array.isArray(raw.loadAreas) || raw.loadAreas.length === 0) {
                errors.push({ field: 'physicalWork.loadAreas', message: 'loadAreas must be a non-empty array', value: raw.loadAreas });
            } else {
                for (const area of raw.loadAreas) {
                    if (typeof area !== 'string' || !PHYSICAL_WORK_LOAD_AREAS.includes(area as PhysicalWorkLoadArea)) {
                        errors.push({ field: 'physicalWork.loadAreas', message: `loadAreas contains unrecognized area: ${area}`, value: area });
                    }
                }
            }
        }
    }

    if (raw.notes !== undefined && raw.notes !== null) {
        if (typeof raw.notes !== 'string' || raw.notes.length > PHYSICAL_WORK_NOTES_MAX_CHARS) {
            errors.push({ field: 'physicalWork.notes', message: `notes must be a string up to ${PHYSICAL_WORK_NOTES_MAX_CHARS} characters`, value: raw.notes });
        }
    }

    if (errors.some(e => e.field.startsWith('physicalWork'))) {
        return undefined;
    }

    return {
        performed: Boolean(raw.performed),
        ...(raw.duration ? { duration: raw.duration as PhysicalWorkDuration } : {}),
        ...(raw.intensity ? { intensity: raw.intensity as PhysicalWorkIntensity } : {}),
        ...(Array.isArray(raw.loadAreas) && raw.loadAreas.length > 0 ? { loadAreas: Array.from(new Set(raw.loadAreas as PhysicalWorkLoadArea[])) } : {}),
        ...(typeof raw.notes === 'string' && raw.notes.trim() ? { notes: raw.notes.trim() } : {}),
    };
}

export function validateCheckin(raw: any): ValidationResult<DailySubjectiveCheckin> {
    const errors: ValidationError[] = [];

    // Required fields
    if (!raw.userId || typeof raw.userId !== 'string') {
        errors.push({ field: 'userId', message: 'User ID is required' });
    }
    if (!raw.date || !isValidDate(raw.date)) {
        errors.push({ field: 'date', message: 'Valid date (YYYY-MM-DD) is required' });
    }

    // Readiness dimensions (1-10 scale, reject invalid values)
    const readinessFields = ['readiness', 'sleepQuality', 'fatigue', 'soreness', 'mentalStress', 'motivation'];
    readinessFields.forEach(field => {
        const value = normalizeEmptyToNull(raw[field]);
        if (value !== null) {
            if (!isInRange(value, 1, 10)) {
                errors.push({
                    field,
                    message: `${field} must be between 1 and 10 or empty`,
                    value
                });
            }
        }
    });

    // Boolean flags (default to false if not provided)
    const booleanFlags = ['painOrInjury', 'illnessSymptoms', 'unusuallyLimitedTime', 'alreadyTrainedToday'];
    booleanFlags.forEach(field => {
        if (raw[field] !== undefined && typeof raw[field] !== 'boolean') {
            errors.push({
                field,
                message: `${field} must be a boolean`,
                value: raw[field]
            });
        }
    });

    // Availability block
    if (raw.availability) {
        if (raw.availability.timeAvailableMin !== undefined) {
            const timeMin = normalizeEmptyToNull(raw.availability.timeAvailableMin);
            if (timeMin !== null && (!isInRange(timeMin, 0, 1440) || !Number.isInteger(timeMin))) {
                errors.push({
                    field: 'availability.timeAvailableMin',
                    message: 'Time available must be a whole number between 0 and 1440 minutes',
                    value: timeMin
                });
            }
        }

        if (raw.availability.preferredModalityToday !== undefined) {
            const modality = normalizeEmptyToNull(raw.availability.preferredModalityToday);
            if (modality !== null && typeof modality !== 'string') {
                errors.push({
                    field: 'availability.preferredModalityToday',
                    message: 'Preferred modality must be a string or empty',
                    value: modality
                });
            }
        }

        if (raw.availability.indoorOnly !== undefined && typeof raw.availability.indoorOnly !== 'boolean') {
            errors.push({
                field: 'availability.indoorOnly',
                message: 'Indoor only must be a boolean',
                value: raw.availability.indoorOnly
            });
        }
    }

    // Notes (optional, normalize empty to null)
    const notes = normalizeEmptyToNull(raw.notes);
    if (notes !== null && typeof notes !== 'string') {
        errors.push({
            field: 'notes',
            message: 'Notes must be a string or empty',
            value: notes
        });
    }

    // Per-region tissue response (Phase 5.4)
    const tissueResponses = validateTissueResponses(raw.tissueResponses, errors);
    const physicalWork = validatePhysicalWork(raw.physicalWork, errors);
    const occupationalBaseline = validateOccupationalBaseline(raw.occupationalBaseline, errors);

    // Hunger 1-10 & timing context (ADR-0039 D-BC-HUNGER)
    let hunger1To10: number | null | undefined = undefined;
    if (raw.hunger1To10 !== undefined) {
        hunger1To10 = normalizeEmptyToNull(raw.hunger1To10);
        if (hunger1To10 !== null) {
            if (typeof hunger1To10 !== 'number' || !isInRange(hunger1To10, 1, 10) || !Number.isInteger(hunger1To10)) {
                errors.push({ field: 'hunger1To10', message: 'hunger1To10 must be a whole number between 1 and 10 or empty', value: hunger1To10 });
            }
        }
    }

    let hungerTiming: DailySubjectiveCheckin['hungerTiming'] = undefined;
    if (raw.hungerTiming !== undefined) {
        hungerTiming = normalizeEmptyToNull(raw.hungerTiming);
        if (hungerTiming !== null && hungerTiming !== 'morning_pre_breakfast' && hungerTiming !== 'other') {
            errors.push({ field: 'hungerTiming', message: "hungerTiming must be 'morning_pre_breakfast', 'other', or empty", value: hungerTiming });
        }
    }

    if (typeof hunger1To10 === 'number') {
        if (!hungerTiming) {
            errors.push({ field: 'hungerTiming', message: 'hungerTiming is required when hunger1To10 is provided' });
        }
    } else if (hunger1To10 === null) {
        if (hungerTiming !== null && hungerTiming !== undefined) {
            errors.push({ field: 'hungerTiming', message: 'hungerTiming must be cleared when hunger1To10 is cleared' });
        }
    } else if (hunger1To10 === undefined && hungerTiming !== undefined && hungerTiming !== null) {
        errors.push({ field: 'hunger1To10', message: 'hunger1To10 is required when hungerTiming is provided' });
    }

    // Nutrition tracking adherence for yesterday (D-1) (ADR-0042 D-NUT-AUTH)
    let nutritionAdherenceYesterday: NutritionTrackingAdherence | null | undefined = undefined;
    if (raw.nutritionAdherenceYesterday !== undefined) {
        const val = normalizeEmptyToNull(raw.nutritionAdherenceYesterday);
        if (val !== null) {
            if (typeof val !== 'string' || !NUTRITION_TRACKING_ADHERENCE_LEVELS.includes(val as NutritionTrackingAdherence)) {
                errors.push({
                    field: 'nutritionAdherenceYesterday',
                    message: `nutritionAdherenceYesterday must be one of: ${NUTRITION_TRACKING_ADHERENCE_LEVELS.join(', ')}, or empty`,
                    value: val,
                });
            } else {
                nutritionAdherenceYesterday = val as NutritionTrackingAdherence;
            }
        } else {
            nutritionAdherenceYesterday = null;
        }
    }

    if (errors.length > 0) {
        return { isValid: false, errors };
    }

    // Build validated check-in object
    const checkin: DailySubjectiveCheckin = {
        userId: raw.userId,
        date: raw.date,
        readiness: normalizeEmptyToNull(raw.readiness),
        sleepQuality: normalizeEmptyToNull(raw.sleepQuality),
        fatigue: normalizeEmptyToNull(raw.fatigue),
        soreness: normalizeEmptyToNull(raw.soreness),
        mentalStress: normalizeEmptyToNull(raw.mentalStress),
        motivation: normalizeEmptyToNull(raw.motivation),
        painOrInjury: raw.painOrInjury ?? false,
        illnessSymptoms: raw.illnessSymptoms ?? false,
        unusuallyLimitedTime: raw.unusuallyLimitedTime ?? false,
        alreadyTrainedToday: raw.alreadyTrainedToday ?? false,
        ...(tissueResponses && Object.keys(tissueResponses).length > 0 ? { tissueResponses } : {}),
        ...(physicalWork ? { physicalWork } : {}),
        ...(occupationalBaseline ? { occupationalBaseline } : {}),
        ...(hunger1To10 !== undefined ? { hunger1To10 } : {}),
        ...(hungerTiming !== undefined ? { hungerTiming } : {}),
        ...(nutritionAdherenceYesterday !== undefined ? { nutritionAdherenceYesterday } : {}),
        availability: {
            timeAvailableMin: normalizeEmptyToNull(raw.availability?.timeAvailableMin),
            preferredModalityToday: normalizeEmptyToNull(raw.availability?.preferredModalityToday),
            indoorOnly: raw.availability?.indoorOnly ?? false
        },
        notes: notes,
        submittedAt: raw.submittedAt || new Date().toISOString(),
        ...(raw.initialSubmittedAt ? { initialSubmittedAt: raw.initialSubmittedAt } : {}),
        ...(typeof raw.editedAfterWearableReveal === 'boolean' ? { editedAfterWearableReveal: raw.editedAfterWearableReveal } : {}),
        dataQuality: computeDataQuality(raw),
        schemaVersion: raw.schemaVersion ?? 1,
        createdAt: raw.createdAt || new Date().toISOString(),
        updatedAt: new Date().toISOString()
    };

    return { isValid: true, data: checkin, errors: [] };
}

// --- Decision journal (Phase 9.0) ---

const DECISION_JOURNAL_KEYS = [
    'userId', 'date', 'externalVerdict', 'externalNote', 'sawEngineVerdictFirst',
    'actualVerdict', 'createdAt', 'updatedAt', 'schemaVersion',
] as const;

function isShadowVerdict(value: unknown): value is ShadowVerdict {
    return typeof value === 'string' && (SHADOW_VERDICTS as readonly string[]).includes(value);
}

/** Strict boundary for `users/{userId}/decision_journal/{date}`, mirroring
 *  `validateCheckin`'s shape but with a closed key set (as every other single-document
 *  stored shape here, e.g. `validateTrainingIntentProfile`) -- this is evidence, and an
 *  unrecognized field silently accepted here is a malformed record that would corrupt the
 *  9.0.5 export rather than fail loudly. */
export function validateDecisionJournalEntry(raw: any): ValidationResult<DecisionJournalEntry> {
    const errors: ValidationError[] = [];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return { isValid: false, errors: [{ field: 'entry', message: 'Entry must be an object' }] };
    }

    const extra = Object.keys(raw).filter(key => !(DECISION_JOURNAL_KEYS as readonly string[]).includes(key));
    if (extra.length > 0) {
        errors.push({ field: 'entry', message: `Unrecognized field(s): ${extra.join(', ')}` });
    }

    if (!raw.userId || typeof raw.userId !== 'string') {
        errors.push({ field: 'userId', message: 'User ID is required' });
    }
    if (!raw.date || !isValidDate(raw.date)) {
        errors.push({ field: 'date', message: 'Valid date (YYYY-MM-DD) is required' });
    }
    if (!isShadowVerdict(raw.externalVerdict)) {
        errors.push({ field: 'externalVerdict', message: `externalVerdict must be one of: ${SHADOW_VERDICTS.join(', ')}` });
    }
    const externalNote = normalizeEmptyToNull(raw.externalNote);
    if (externalNote !== null && typeof externalNote !== 'string') {
        errors.push({ field: 'externalNote', message: 'externalNote must be a string or empty' });
    }
    if (typeof raw.sawEngineVerdictFirst !== 'boolean') {
        errors.push({ field: 'sawEngineVerdictFirst', message: 'sawEngineVerdictFirst is required and must be a boolean' });
    }
    if (raw.actualVerdict !== undefined && raw.actualVerdict !== null && !isShadowVerdict(raw.actualVerdict)) {
        errors.push({ field: 'actualVerdict', message: `actualVerdict must be one of: ${SHADOW_VERDICTS.join(', ')}` });
    }
    if (!raw.createdAt || typeof raw.createdAt !== 'string') {
        errors.push({ field: 'createdAt', message: 'createdAt is required' });
    }
    if (!raw.updatedAt || typeof raw.updatedAt !== 'string') {
        errors.push({ field: 'updatedAt', message: 'updatedAt is required' });
    }
    if (raw.schemaVersion !== undefined && raw.schemaVersion !== 1) {
        errors.push({ field: 'schemaVersion', message: 'schemaVersion must be 1' });
    }

    if (errors.length > 0) return { isValid: false, errors };

    const entry: DecisionJournalEntry = {
        userId: raw.userId,
        date: raw.date,
        externalVerdict: raw.externalVerdict,
        ...(externalNote !== null ? { externalNote } : {}),
        sawEngineVerdictFirst: raw.sawEngineVerdictFirst,
        ...(isShadowVerdict(raw.actualVerdict) ? { actualVerdict: raw.actualVerdict } : {}),
        createdAt: raw.createdAt,
        updatedAt: raw.updatedAt,
        schemaVersion: 1,
    };

    return { isValid: true, data: entry, errors: [] };
}

// --- Data Quality Computation ---

export function computeDataQuality(raw: any): { isComplete: boolean; missingFields: string[] } {
    const missingFields: string[] = [];

    // Required fields for completeness
    const readinessFields = ['readiness', 'sleepQuality', 'fatigue', 'soreness', 'mentalStress', 'motivation'];
    readinessFields.forEach(field => {
        const value = normalizeEmptyToNull(raw[field]);
        if (value === null) {
            missingFields.push(field);
        }
    });

    // Boolean flags must be present (even if false)
    if (raw.painOrInjury === undefined) missingFields.push('painOrInjury');
    if (raw.illnessSymptoms === undefined) missingFields.push('illnessSymptoms');
    if (raw.unusuallyLimitedTime === undefined) missingFields.push('unusuallyLimitedTime');
    if (raw.alreadyTrainedToday === undefined) missingFields.push('alreadyTrainedToday');

    // Time available must be present
    const timeAvailable = normalizeEmptyToNull(raw.availability?.timeAvailableMin);
    if (timeAvailable === null) {
        missingFields.push('timeAvailableMin');
    }

    return {
        isComplete: missingFields.length === 0,
        missingFields
    };
}

// --- Goal Validation ---

export function validateGoal(raw: any): ValidationResult<UserGoal> {
    const errors: ValidationError[] = [];

    // Required fields
    if (!raw.userId || typeof raw.userId !== 'string') {
        errors.push({ field: 'userId', message: 'User ID is required' });
    }
    if (!raw.title || typeof raw.title !== 'string' || raw.title.trim() === '') {
        errors.push({ field: 'title', message: 'Title is required' });
    }

    // Category: only ever taken from the caller for an OPEN-ENDED goal (no targetDate).
    // A dated goal's category is derived below from targetDate, regardless of what raw
    // sends -- see deriveGoalCategory. This is what keeps category from ever going stale:
    // it's never trusted as stored input for a dated goal, only ever recomputed.
    const rawTargetDate = normalizeEmptyToNull(raw.targetDate);
    const validCategories: GoalCategory[] = ['short-term', 'mid-term', 'long-term'];
    if (!rawTargetDate && (!raw.category || !validCategories.includes(raw.category))) {
        errors.push({
            field: 'category',
            message: `Category must be one of: ${validCategories.join(', ')} (required for an open-ended goal with no target date)`
        });
    }

    // Domain validation
    const validDomains: GoalDomain[] = ['endurance', 'strength', 'speed', 'power', 'mobility', 'weight_loss', 'general_fitness', 'other'];
    if (!raw.domain || !validDomains.includes(raw.domain)) {
        errors.push({
            field: 'domain',
            message: `Domain must be one of: ${validDomains.join(', ')}`
        });
    }

    // Priority validation (1-5)
    if (!isInRange(raw.priority, 1, 5) || !Number.isInteger(raw.priority)) {
        errors.push({
            field: 'priority',
            message: 'Priority must be an integer between 1 and 5'
        });
    }

    // Status validation
    const validStatuses: GoalStatus[] = ['active', 'paused', 'completed', 'archived'];
    if (!raw.status || !validStatuses.includes(raw.status)) {
        errors.push({
            field: 'status',
            message: `Status must be one of: ${validStatuses.join(', ')}`
        });
    }

    // Optional fields validation
    if (raw.description !== undefined) {
        const desc = normalizeEmptyToNull(raw.description);
        if (desc !== null && typeof desc !== 'string') {
            errors.push({
                field: 'description',
                message: 'Description must be a string or empty'
            });
        }
    }

    if (rawTargetDate !== null && !isValidDate(rawTargetDate)) {
        errors.push({
            field: 'targetDate',
            message: 'Target date must be a valid date (YYYY-MM-DD) or empty'
        });
    }

    // Event fields: only meaningful alongside a target date (a race needs a date).
    const validEventCategories: UserEvent['category'][] = ['running_race', 'cycling_event', 'triathlon', 'strength_meet', 'general_target', 'fitness_race'];
    const rawEventCategory = normalizeEmptyToNull(raw.eventCategory);
    if (rawEventCategory !== null) {
        if (!validEventCategories.includes(rawEventCategory)) {
            errors.push({
                field: 'eventCategory',
                message: `Event category must be one of: ${validEventCategories.join(', ')}`
            });
        }
        if (!rawTargetDate) {
            errors.push({
                field: 'eventCategory',
                message: 'An event needs a target date'
            });
        }
    }

    const rawEventPreset = normalizeEmptyToNull(raw.eventPreset);
    if (rawEventPreset !== null || rawEventCategory === 'fitness_race') {
        const presetIds = validEventCategories.includes(rawEventCategory) ? EVENT_PRESETS[rawEventCategory as UserEvent['category']].map(p => p.id) : [];
        if (!rawEventCategory || !presetIds.includes(rawEventPreset)) {
            errors.push({
                field: 'eventPreset',
                message: 'Event preset must be a valid style for the selected event category'
            });
        }
    }

    const validEventLifecycles: NonNullable<UserGoal['eventLifecycle']>[] = ['scheduled', 'completed', 'DNS', 'DNF', 'cancelled'];
    if (raw.eventLifecycle !== undefined && raw.eventLifecycle !== null && !validEventLifecycles.includes(raw.eventLifecycle)) {
        errors.push({
            field: 'eventLifecycle',
            message: `Event status must be one of: ${validEventLifecycles.join(', ')}`
        });
    }
    if (raw.eventLifecycle !== undefined && raw.eventLifecycle !== null && (!rawTargetDate || !rawEventCategory)) {
        errors.push({
            field: 'eventLifecycle',
            message: 'Event status requires a dated event category'
        });
    }

    // Race-date uncertainty (ADR-0012 Task 2.3): only meaningful alongside a dated event.
    // Structural checks happen here (validation's job is guarding untyped raw input);
    // validateEventTiming's own ordering/confirmation invariants run once the shape is
    // already known to be a real EventTiming.
    const rawTiming: EventTiming | null = raw.timing !== undefined && raw.timing !== null ? raw.timing : null;
    if (rawTiming !== null) {
        if (!rawTargetDate || !rawEventCategory) {
            errors.push({ field: 'timing', message: 'Event timing requires a dated event category' });
        } else if (
            typeof rawTiming.earliestDate !== 'string' || !isValidDate(rawTiming.earliestDate) ||
            typeof rawTiming.latestDate !== 'string' || !isValidDate(rawTiming.latestDate) ||
            typeof rawTiming.planningDate !== 'string' || !isValidDate(rawTiming.planningDate) ||
            (rawTiming.confirmedDate !== undefined && rawTiming.confirmedDate !== null
                && (typeof rawTiming.confirmedDate !== 'string' || !isValidDate(rawTiming.confirmedDate)))
        ) {
            errors.push({ field: 'timing', message: 'Event timing dates must be valid dates (YYYY-MM-DD)' });
        } else {
            const timingResult = validateEventTiming(rawTiming, `goal/${raw.userId ?? 'unknown'}`);
            if (timingResult.status === 'INVALID') {
                errors.push({
                    field: 'timing',
                    message: `Event timing is inconsistent: ${timingResult.issues.map(i => i.code).join(', ')}`
                });
            }
        }
    }

    const rawTaper: EventTaperSpec | null = raw.taper !== undefined && raw.taper !== null ? raw.taper : null;
    if (rawTaper !== null) {
        const planningDate = rawTiming?.planningDate ?? rawTargetDate;
        if (!rawTargetDate || !rawEventCategory) {
            errors.push({ field: 'taper', message: 'Taper requires a dated event category' });
        } else if (typeof rawTaper.startDate !== 'string' || !isValidDate(rawTaper.startDate)) {
            errors.push({ field: 'taper', message: 'Taper start date must be a valid date (YYYY-MM-DD)' });
        } else if (planningDate && rawTaper.startDate >= planningDate) {
            errors.push({ field: 'taper', message: 'Taper start date must precede the planned event date' });
        }
    }

    if (raw.targetOutcome !== undefined) {
        const outcome = normalizeEmptyToNull(raw.targetOutcome);
        if (outcome !== null && typeof outcome !== 'string') {
            errors.push({ field: 'targetOutcome', message: 'Target outcome must be a string or empty' });
        }
    }

    // Typed performance target (ADR-0041). This is a STRUCTURAL check only -- shape,
    // kind and exact keys. Registry/subject membership and domain/family consistency are
    // semantic checks that deliberately live in engine/performanceTargetValidation.ts's
    // validatePerformanceTargetForDomain instead, enforced by goalService.ts's
    // read/write boundary: validationCore.ts is reachable from production
    // selection/ranking modules via the engine/validation.ts barrel, and pulling the
    // observations metric/performance-test registries in here would violate the OV1.4
    // evidence-isolation boundary (observations/architecture.test.ts). A present-but-
    // structurally-invalid performanceTarget still fails the whole goal closed here; it
    // never silently falls back to the legacy free-text triple.
    let validatedPerformanceTarget: GoalPerformanceTarget | null = null;
    if (raw.performanceTarget !== undefined && raw.performanceTarget !== null) {
        const rawTarget = raw.performanceTarget;
        const rawSubject = rawTarget && typeof rawTarget === 'object' ? rawTarget.subjectRef : undefined;
        const isExerciseSubject = !!rawSubject && typeof rawSubject === 'object' && rawSubject.kind === 'exercise'
            && typeof rawSubject.exerciseId === 'string' && rawSubject.exerciseId.trim() !== ''
            && Object.keys(rawSubject).every(key => key === 'kind' || key === 'exerciseId');
        const isTestSubject = !!rawSubject && typeof rawSubject === 'object' && rawSubject.kind === 'performance_test'
            && typeof rawSubject.performanceTestId === 'string' && rawSubject.performanceTestId.trim() !== ''
            && Object.keys(rawSubject).every(key => key === 'kind' || key === 'performanceTestId');

        const structurallyValid = !!rawTarget && typeof rawTarget === 'object'
            && rawTarget.kind === 'performance_metric'
            && typeof rawTarget.metricId === 'string' && rawTarget.metricId.trim() !== ''
            && typeof rawTarget.targetValue === 'number' && Number.isFinite(rawTarget.targetValue)
            && (isExerciseSubject || isTestSubject)
            && Object.keys(rawTarget).every(key => ['kind', 'metricId', 'subjectRef', 'targetValue'].includes(key));

        if (!structurallyValid) {
            errors.push({ field: 'performanceTarget', message: 'Performance target is malformed' });
        } else {
            validatedPerformanceTarget = {
                kind: 'performance_metric',
                metricId: rawTarget.metricId,
                subjectRef: isExerciseSubject
                    ? { kind: 'exercise', exerciseId: rawSubject.exerciseId }
                    : { kind: 'performance_test', performanceTestId: rawSubject.performanceTestId },
                targetValue: rawTarget.targetValue,
            };
        }
    }

    if (errors.length > 0) {
        return { isValid: false, errors };
    }

    const goal: UserGoal = {
        userId: raw.userId,
        // Derived, never trusted from raw, whenever a target date exists -- see the
        // module doc comment on UserGoal.category in models.ts.
        category: rawTargetDate ? deriveGoalCategory(rawTargetDate, getLocalDateString()) : raw.category,
        domain: raw.domain,
        title: raw.title.trim(),
        description: normalizeEmptyToNull(raw.description),
        priority: raw.priority,
        status: raw.status,
        performanceTarget: validatedPerformanceTarget,
        // A valid typed target wins and legacy fields are cleared on write (ADR-0041) --
        // never leave two competing target representations persisted for one goal.
        targetMetric: validatedPerformanceTarget ? null : normalizeEmptyToNull(raw.targetMetric),
        targetValue: validatedPerformanceTarget ? null : normalizeEmptyToNull(raw.targetValue),
        targetUnit: validatedPerformanceTarget ? null : normalizeEmptyToNull(raw.targetUnit),
        targetDate: rawTargetDate,
        targetOutcome: normalizeEmptyToNull(raw.targetOutcome),
        ...(rawEventCategory ? { eventCategory: rawEventCategory as UserEvent['category'] } : {}),
        ...(rawEventPreset ? { eventPreset: rawEventPreset } : {}),
        ...(raw.eventLifecycle ? { eventLifecycle: raw.eventLifecycle } : {}),
        // Rebuilt from only the recognized sub-fields (not a raw pass-through), same as
        // every other field above -- already known valid at this point (errors.length
        // guard returned above otherwise).
        ...(rawTiming ? {
            timing: {
                earliestDate: rawTiming.earliestDate,
                latestDate: rawTiming.latestDate,
                planningDate: rawTiming.planningDate,
                ...(rawTiming.confirmedDate ? { confirmedDate: rawTiming.confirmedDate } : {}),
            }
        } : {}),
        ...(rawTaper ? { taper: { startDate: rawTaper.startDate } } : {}),
        schemaVersion: raw.schemaVersion ?? 1,
        createdAt: raw.createdAt || new Date().toISOString(),
        updatedAt: new Date().toISOString()
    };

    return { isValid: true, data: goal, errors: [] };
}

// --- Constraint Validation ---

export function validateConstraint(raw: any): ValidationResult<UserConstraint> {
    const errors: ValidationError[] = [];

    // Required fields
    if (!raw.userId || typeof raw.userId !== 'string') {
        errors.push({ field: 'userId', message: 'User ID is required' });
    }
    if (!raw.key || typeof raw.key !== 'string' || raw.key.trim() === '') {
        errors.push({ field: 'key', message: 'Key is required' });
    }
    if (!raw.displayName || typeof raw.displayName !== 'string' || raw.displayName.trim() === '') {
        errors.push({ field: 'displayName', message: 'Display name is required' });
    }

    if (raw.label !== undefined && typeof raw.label !== 'string') {
        errors.push({ field: 'label', message: 'Label must be a string when provided' });
    }

    // Type validation
    const validTypes: ConstraintType[] = ['boolean', 'number', 'string', 'string_array'];
    if (!raw.type || !validTypes.includes(raw.type)) {
        errors.push({
            field: 'type',
            message: `Type must be one of: ${validTypes.join(', ')}`
        });
    }

    // Severity validation
    const validSeverities: ConstraintSeverity[] = ['hard', 'soft'];
    if (!raw.severity || !validSeverities.includes(raw.severity)) {
        errors.push({
            field: 'severity',
            message: `Severity must be one of: ${validSeverities.join(', ')}`
        });
    }

    // Category validation
    const validCategories: ConstraintCategory[] = ['equipment', 'physical_caution', 'schedule', 'environment', 'custom'];
    if (!raw.category || !validCategories.includes(raw.category)) {
        errors.push({
            field: 'category',
            message: `Category must be one of: ${validCategories.join(', ')}`
        });
    }

    // Value type consistency
    if (raw.type && raw.value !== undefined) {
        switch (raw.type) {
            case 'boolean':
                if (typeof raw.value !== 'boolean') {
                    errors.push({
                        field: 'value',
                        message: 'Value must be a boolean for boolean type'
                    });
                }
                break;
            case 'number':
                if (typeof raw.value !== 'number') {
                    errors.push({
                        field: 'value',
                        message: 'Value must be a number for number type'
                    });
                }
                break;
            case 'string':
                if (typeof raw.value !== 'string') {
                    errors.push({
                        field: 'value',
                        message: 'Value must be a string for string type'
                    });
                }
                break;
            case 'string_array':
                if (!Array.isArray(raw.value) || !raw.value.every((v: any) => typeof v === 'string')) {
                    errors.push({
                        field: 'value',
                        message: 'Value must be an array of strings for string_array type'
                    });
                }
                break;
        }
    }

    // Active status validation
    if (typeof raw.isActive !== 'boolean') {
        errors.push({
            field: 'isActive',
            message: 'Active status must be a boolean'
        });
    }

    if (errors.length > 0) {
        return { isValid: false, errors };
    }

    const constraint: UserConstraint = {
        userId: raw.userId,
        key: raw.key.trim(),
        label: (raw.label || raw.displayName).trim(),
        valueType: raw.valueType || raw.type,
        type: raw.type,
        value: raw.value,
        severity: raw.severity,
        isActive: raw.isActive ?? true,
        category: raw.category,
        displayName: raw.displayName.trim(),
        description: normalizeEmptyToNull(raw.description),
        schemaVersion: raw.schemaVersion ?? 1,
        createdAt: raw.createdAt || new Date().toISOString(),
        updatedAt: new Date().toISOString()
    };

    return { isValid: true, data: constraint, errors: [] };
}

// --- Preferences Validation ---

export function validatePreferences(raw: any): ValidationResult<UserPreferences> {
    const errors: ValidationError[] = [];

    // Required fields
    if (!raw.userId || typeof raw.userId !== 'string') {
        errors.push({ field: 'userId', message: 'User ID is required' });
    }

    // Recovery style validation
    const validRecoveryStyles: RecoveryStyle[] = ['passive', 'active', 'mixed'];
    if (!raw.preferredRecoveryStyle || !validRecoveryStyles.includes(raw.preferredRecoveryStyle)) {
        errors.push({
            field: 'preferredRecoveryStyle',
            message: `Preferred recovery style must be one of: ${validRecoveryStyles.join(', ')}`
        });
    }

    // Time preferences validation
    if (!isInRange(raw.defaultWeekdayTimeMin, 1, 1440) || !Number.isInteger(raw.defaultWeekdayTimeMin)) {
        errors.push({
            field: 'defaultWeekdayTimeMin',
            message: 'Default weekday time must be a whole number between 1 and 1440 minutes'
        });
    }

    if (!isInRange(raw.defaultWeekendTimeMin, 1, 1440) || !Number.isInteger(raw.defaultWeekendTimeMin)) {
        errors.push({
            field: 'defaultWeekendTimeMin',
            message: 'Default weekend time must be a whole number between 1 and 1440 minutes'
        });
    }

    // Time of day validation
    const validTimesOfDay: TimeOfDay[] = ['morning', 'midday', 'evening', 'flexible'];
    if (!raw.preferredTimeOfDay || !validTimesOfDay.includes(raw.preferredTimeOfDay)) {
        errors.push({
            field: 'preferredTimeOfDay',
            message: `Preferred time of day must be one of: ${validTimesOfDay.join(', ')}`
        });
    }

    // Modality arrays validation
    if (!Array.isArray(raw.preferredModalities)) {
        errors.push({
            field: 'preferredModalities',
            message: 'Preferred modalities must be an array'
        });
    } else if (!raw.preferredModalities.every((m: any) => typeof m === 'string')) {
        errors.push({
            field: 'preferredModalities',
            message: 'All preferred modalities must be strings'
        });
    }

    if (!Array.isArray(raw.avoidedModalities)) {
        errors.push({
            field: 'avoidedModalities',
            message: 'Avoided modalities must be an array'
        });
    } else if (!raw.avoidedModalities.every((m: any) => typeof m === 'string')) {
        errors.push({
            field: 'avoidedModalities',
            message: 'All avoided modalities must be strings'
        });
    }

    if (raw.deprioritizedModalities !== undefined) {
        if (!Array.isArray(raw.deprioritizedModalities)) {
            errors.push({
                field: 'deprioritizedModalities',
                message: 'Deprioritized modalities must be an array'
            });
        } else if (!raw.deprioritizedModalities.every((m: any) => typeof m === 'string')) {
            errors.push({
                field: 'deprioritizedModalities',
                message: 'All deprioritized modalities must be strings'
            });
        }
    }

    if (raw.unavailableModalities !== undefined) {
        const validUnavailableModalities = ['Running', 'Cycling', 'Swimming', 'Walking', 'Strength', 'Field', 'Mobility', 'Cross Training', 'Rowing'];
        if (!Array.isArray(raw.unavailableModalities)) {
            errors.push({ field: 'unavailableModalities', message: 'Unavailable modalities must be an array' });
        } else if (!raw.unavailableModalities.every((m: any) => validUnavailableModalities.includes(m))) {
            errors.push({ field: 'unavailableModalities', message: 'Unavailable modalities must be supported canonical modalities' });
        }
    }

    // Explanation verbosity validation
    const validVerbosity: ExplanationVerbosity[] = ['brief', 'detailed', 'technical'];
    if (!raw.explanationVerbosity || !validVerbosity.includes(raw.explanationVerbosity)) {
        errors.push({
            field: 'explanationVerbosity',
            message: `Explanation verbosity must be one of: ${validVerbosity.join(', ')}`
        });
    }

    if (raw.conservativeBias !== undefined && typeof raw.conservativeBias !== 'boolean') {
        errors.push({
            field: 'conservativeBias',
            message: 'Conservative bias must be a boolean'
        });
    }

    if (raw.shadowModeEnabled !== undefined && typeof raw.shadowModeEnabled !== 'boolean') {
        errors.push({
            field: 'shadowModeEnabled',
            message: 'Shadow mode enabled must be a boolean'
        });
    }

    if (raw.engineRecommendationsEnabled !== undefined && typeof raw.engineRecommendationsEnabled !== 'boolean') {
        errors.push({
            field: 'engineRecommendationsEnabled',
            message: 'Engine recommendations enabled must be a boolean'
        });
    }

    // Preferred units validation
    if (!raw.preferredUnits || typeof raw.preferredUnits !== 'object') {
        errors.push({
            field: 'preferredUnits',
            message: 'Preferred units object is required'
        });
    } else {
        const validDistance = ['km', 'miles'];
        const validWeight = ['kg', 'lbs'];
        const validTemperature = ['celsius', 'fahrenheit'];

        if (!validDistance.includes(raw.preferredUnits.distance)) {
            errors.push({
                field: 'preferredUnits.distance',
                message: `Distance unit must be one of: ${validDistance.join(', ')}`
            });
        }

        if (!validWeight.includes(raw.preferredUnits.weight)) {
            errors.push({
                field: 'preferredUnits.weight',
                message: `Weight unit must be one of: ${validWeight.join(', ')}`
            });
        }

        if (!validTemperature.includes(raw.preferredUnits.temperature)) {
            errors.push({
                field: 'preferredUnits.temperature',
                message: `Temperature unit must be one of: ${validTemperature.join(', ')}`
            });
        }
    }

    if (raw.performanceProfile !== undefined) {
        if (typeof raw.performanceProfile !== 'object' || raw.performanceProfile === null) {
            errors.push({ field: 'performanceProfile', message: 'Performance profile must be an object' });
        } else {
            for (const key of ['ftpWatts', 'thresholdPaceSecPerKm', 'lthrBpm'] as const) {
                const value = raw.performanceProfile[key];
                if (value !== undefined && value !== null && (!Number.isFinite(value) || value <= 0)) {
                    errors.push({ field: `performanceProfile.${key}`, message: 'Must be a positive number when supplied' });
                }
            }
            if (raw.performanceProfile.targetSources !== undefined &&
                (typeof raw.performanceProfile.targetSources !== 'object' || raw.performanceProfile.targetSources === null ||
                 !Object.entries(raw.performanceProfile.targetSources).every(([key, value]) =>
                    // Keys and values must match AthletePerformanceProfile.targetSources / TargetSource
                    // (workouts/models.ts) exactly -- this previously allowed only
                    // ftpWatts/thresholdPaceSecPerKm/lthrBpm with garmin/manual, which rejected
                    // every real document as soon as the Garmin weight/body-composition sync
                    // (firestore_repository.py upsert_garmin_performance_targets) started writing
                    // weightKg/bodyFatPct keys, or a coach-assigned target's 'coach' source.
                    ['ftpWatts', 'thresholdPaceSecPerKm', 'lthrBpm', 'cyclingLthr', 'runningLthr', 'weightKg', 'bodyFatPct'].includes(key)
                    && ['garmin', 'manual', 'coach', 'derived'].includes(value as string)))) {
                errors.push({ field: 'performanceProfile.targetSources', message: 'Target sources must be garmin, manual, coach or derived for a supported target' });
            }
            if (raw.performanceProfile.garmin !== undefined) {
                const garmin = raw.performanceProfile.garmin;
                if (typeof garmin !== 'object' || garmin === null || typeof garmin.fetchedAt !== 'string') {
                    errors.push({ field: 'performanceProfile.garmin', message: 'Garmin profile must include a fetchedAt timestamp' });
                } else {
                    for (const key of ['ftpWatts', 'thresholdPaceSecPerKm', 'lthrBpm'] as const) {
                        const value = garmin[key];
                        if (value !== undefined && value !== null && (!Number.isFinite(value) || value <= 0)) {
                            errors.push({ field: `performanceProfile.garmin.${key}`, message: 'Must be a positive number when supplied' });
                        }
                    }
                }
            }
            if (raw.performanceProfile.estimated1RmKg !== undefined &&
                (typeof raw.performanceProfile.estimated1RmKg !== 'object' ||
                 !Object.values(raw.performanceProfile.estimated1RmKg).every((value) => typeof value === 'number' && Number.isFinite(value) && value > 0))) {
                errors.push({ field: 'performanceProfile.estimated1RmKg', message: 'All estimated 1RM values must be positive numbers' });
            }
            // ADR-0021 D-1RMSRC: per-exercise provenance for estimated1RmKg.
            if (raw.performanceProfile.estimated1RmSources !== undefined) {
                const validSources = ['garmin', 'manual', 'coach', 'derived'];
                const sources = raw.performanceProfile.estimated1RmSources;
                const isValid = typeof sources === 'object' && sources !== null &&
                    Object.values(sources).every((entry: any) =>
                        typeof entry === 'object' && entry !== null &&
                        validSources.includes(entry.source) &&
                        (entry.computedAt === undefined || typeof entry.computedAt === 'string'));
                if (!isValid) {
                    errors.push({ field: 'performanceProfile.estimated1RmSources', message: 'Each 1RM source entry must have a valid source (garmin, manual, coach or derived) and an optional computedAt string' });
                }
            }
        }
    }

    if (errors.length > 0) {
        return { isValid: false, errors };
    }

    const preferences: UserPreferences = {
        userId: raw.userId,
        preferredRecoveryStyle: raw.preferredRecoveryStyle,
        defaultWeekdayTimeMin: raw.defaultWeekdayTimeMin,
        defaultWeekendTimeMin: raw.defaultWeekendTimeMin,
        preferredTimeOfDay: raw.preferredTimeOfDay,
        preferredModalities: raw.preferredModalities,
        deprioritizedModalities: raw.deprioritizedModalities ?? [],
        avoidedModalities: raw.avoidedModalities,
        unavailableModalities: raw.unavailableModalities ?? [],
        explanationVerbosity: raw.explanationVerbosity,
        conservativeBias: raw.conservativeBias ?? false,
        ...(raw.shadowModeEnabled !== undefined ? { shadowModeEnabled: raw.shadowModeEnabled } : {}),
        ...(raw.engineRecommendationsEnabled !== undefined ? { engineRecommendationsEnabled: raw.engineRecommendationsEnabled } : {}),
        preferredUnits: raw.preferredUnits,
        ...(raw.performanceProfile ? { performanceProfile: raw.performanceProfile } : {}),
        schemaVersion: raw.schemaVersion ?? 1,
        createdAt: raw.createdAt || new Date().toISOString(),
        updatedAt: new Date().toISOString()
    };

    return { isValid: true, data: preferences, errors: [] };
}

// --- Fixed Activity Validation ---

const STIMULUS_AXES: (keyof WorkoutStimulusProfile)[] = [
    'aerobicEndurance', 'thresholdPower', 'vo2MaxPower', 'repeatedSurges',
    'sprintPower', 'fatigueResistance', 'maxStrength', 'hypertrophy',
];

const COST_DIMENSIONS: (keyof WorkoutCostProfile)[] = [
    'systemic', 'cardiovascular', 'lowerBody', 'upperBody', 'impactTissue', 'neuromuscular',
];

const TRAINING_ENVIRONMENTS: TrainingEnvironment[] = ['indoor', 'outdoor', 'either'];

const MAX_EQUIPMENT_ITEMS = 20;
const MAX_EQUIPMENT_ITEM_LENGTH = 50;

/** Every key must be a recognized axis and every value a finite 0..1 number. Since
 *  #1202 (ADR-0053) firestore.rules' hasValidExpectedStimulus/hasValidExpectedCost bound
 *  only the map keys and size, so this is the write-time owner of the 0..1 axis values. */
function validateProfileMap<K extends string>(
    raw: any,
    axes: readonly K[],
    field: string,
    errors: ValidationError[]
): Partial<Record<K, number>> | undefined {
    if (raw === undefined || raw === null) return undefined;
    if (typeof raw !== 'object' || Array.isArray(raw)) {
        errors.push({ field, message: `${field} must be an object` });
        return undefined;
    }
    const keys = Object.keys(raw);
    const result: Partial<Record<K, number>> = {};
    for (const key of keys) {
        if (!(axes as readonly string[]).includes(key)) {
            errors.push({ field, message: `${field} has unrecognized key '${key}'` });
            continue;
        }
        const value = raw[key];
        if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
            errors.push({ field, message: `${field}.${key} must be a number in [0, 1]` });
            continue;
        }
        result[key as K] = value;
    }
    return result;
}

/** Phase 6.2b / D6-B: a TRUE day-wide restriction, deliberately separate from and
 *  independently validated from the activity's own `environment`/`equipment` above --
 *  see FixedActivity's own doc comment in models.ts. firestore.rules'
 *  hasValidAvailabilityContextOverride bounds the keys and equipment list; since #1202
 *  (ADR-0053) the environment enum is owned here alone. */
function validateAvailabilityContextOverride(
    raw: any,
    errors: ValidationError[]
): FixedActivity['availabilityContextOverride'] | undefined {
    if (raw === undefined || raw === null) return undefined;
    if (typeof raw !== 'object' || Array.isArray(raw)) {
        errors.push({ field: 'availabilityContextOverride', message: 'availabilityContextOverride must be an object' });
        return undefined;
    }
    const allowedKeys = ['environment', 'equipment'];
    const extraKeys = Object.keys(raw).filter(key => !allowedKeys.includes(key));
    if (extraKeys.length > 0) {
        errors.push({ field: 'availabilityContextOverride', message: `availabilityContextOverride has unrecognized key(s): ${extraKeys.join(', ')}` });
    }

    let environment: TrainingEnvironment | undefined;
    if (raw.environment !== undefined) {
        if (!TRAINING_ENVIRONMENTS.includes(raw.environment)) {
            errors.push({ field: 'availabilityContextOverride.environment', message: `environment must be one of: ${TRAINING_ENVIRONMENTS.join(', ')}` });
        } else {
            environment = raw.environment;
        }
    }

    let equipment: string[] | undefined;
    if (raw.equipment !== undefined) {
        if (!Array.isArray(raw.equipment) || raw.equipment.length > MAX_EQUIPMENT_ITEMS) {
            errors.push({ field: 'availabilityContextOverride.equipment', message: `equipment must be a list of at most ${MAX_EQUIPMENT_ITEMS} items` });
        } else if (raw.equipment.some((item: unknown) => typeof item !== 'string' || item.length > MAX_EQUIPMENT_ITEM_LENGTH)) {
            errors.push({ field: 'availabilityContextOverride.equipment', message: `Every equipment item must be a string of at most ${MAX_EQUIPMENT_ITEM_LENGTH} characters` });
        } else {
            equipment = raw.equipment;
        }
    }

    if (environment === undefined && equipment === undefined) return undefined;
    return {
        ...(environment !== undefined ? { environment } : {}),
        ...(equipment !== undefined ? { equipment } : {}),
    };
}

export function validateFixedActivity(raw: any): ValidationResult<FixedActivity> {
    const errors: ValidationError[] = [];

    if (!raw.userId || typeof raw.userId !== 'string') {
        errors.push({ field: 'userId', message: 'User ID is required' });
    }
    if (!raw.title || typeof raw.title !== 'string' || raw.title.trim() === '') {
        errors.push({ field: 'title', message: 'Title is required' });
    } else if (raw.title.length > 200) {
        errors.push({ field: 'title', message: 'Title must be 200 characters or fewer' });
    }
    if (!raw.date || typeof raw.date !== 'string' || !isValidDate(raw.date)) {
        errors.push({ field: 'date', message: 'Date must be a valid date (YYYY-MM-DD)' });
    }
    if (!Number.isInteger(raw.durationMin) || raw.durationMin <= 0 || raw.durationMin > 1440) {
        errors.push({ field: 'durationMin', message: 'Duration must be an integer between 1 and 1440 minutes' });
    }
    if (typeof raw.fixed !== 'boolean') {
        errors.push({ field: 'fixed', message: 'fixed (movable vs immovable) is required' });
    }
    if (!raw.environment || !TRAINING_ENVIRONMENTS.includes(raw.environment)) {
        errors.push({ field: 'environment', message: `Environment must be one of: ${TRAINING_ENVIRONMENTS.join(', ')}` });
    }
    if (typeof raw.isCompleted !== 'boolean') {
        errors.push({ field: 'isCompleted', message: 'isCompleted is required' });
    }

    let equipment: string[] = [];
    if (raw.equipment !== undefined) {
        if (!Array.isArray(raw.equipment) || raw.equipment.length > MAX_EQUIPMENT_ITEMS) {
            errors.push({ field: 'equipment', message: `equipment must be a list of at most ${MAX_EQUIPMENT_ITEMS} items` });
        } else if (raw.equipment.some((item: unknown) => typeof item !== 'string' || item.length > MAX_EQUIPMENT_ITEM_LENGTH)) {
            errors.push({ field: 'equipment', message: `Every equipment item must be a string of at most ${MAX_EQUIPMENT_ITEM_LENGTH} characters` });
        } else {
            equipment = raw.equipment;
        }
    }

    if (raw.startTime !== undefined && raw.startTime !== null && typeof raw.startTime !== 'string') {
        errors.push({ field: 'startTime', message: 'startTime must be a string' });
    }

    if (raw.availabilityOverride !== undefined && raw.availabilityOverride !== null) {
        if (typeof raw.availabilityOverride !== 'number' || !Number.isFinite(raw.availabilityOverride) || raw.availabilityOverride < 0 || raw.availabilityOverride > 1440) {
            errors.push({ field: 'availabilityOverride', message: 'availabilityOverride must be a number of minutes in [0, 1440]' });
        }
    }

    const expectedStimulus = validateProfileMap(raw.expectedStimulus, STIMULUS_AXES, 'expectedStimulus', errors);
    const expectedCost = validateProfileMap(raw.expectedCost, COST_DIMENSIONS, 'expectedCost', errors);
    const availabilityContextOverride = validateAvailabilityContextOverride(raw.availabilityContextOverride, errors);

    if (errors.length > 0) {
        return { isValid: false, errors };
    }

    const activity: FixedActivity = {
        id: raw.id ?? '',
        userId: raw.userId,
        title: raw.title.trim(),
        date: raw.date,
        durationMin: raw.durationMin,
        fixed: raw.fixed,
        environment: raw.environment,
        equipment,
        isCompleted: raw.isCompleted,
        ...(raw.startTime ? { startTime: raw.startTime } : {}),
        ...(expectedStimulus && Object.keys(expectedStimulus).length > 0 ? { expectedStimulus } : {}),
        ...(expectedCost && Object.keys(expectedCost).length > 0 ? { expectedCost } : {}),
        ...(typeof raw.availabilityOverride === 'number' ? { availabilityOverride: raw.availabilityOverride } : {}),
        ...(availabilityContextOverride ? { availabilityContextOverride } : {}),
        createdAt: raw.createdAt || new Date().toISOString(),
        updatedAt: new Date().toISOString(),
    };

    return { isValid: true, data: activity, errors: [] };
}

// --- Daily Recommendation Validation ---

function isValidSessionSourceRef(value: any): value is SessionSourceRef {
    if (!value || typeof value !== 'object') return false;
    if (value.kind === 'catalog') return typeof value.workoutId === 'string' && value.workoutId.length > 0 && typeof value.catalogVersion === 'string' && value.catalogVersion.length > 0;
    if (value.kind === 'external_plan') return typeof value.planId === 'string' && Number.isInteger(value.revision) && value.revision >= 1 && typeof value.sessionId === 'string' && typeof value.contentHash === 'string';
    if (value.kind === 'manual') return typeof value.definitionId === 'string' && Number.isInteger(value.revision) && value.revision >= 1 && typeof value.contentHash === 'string';
    return value.kind === 'unplanned_fixture' && typeof value.fixtureId === 'string' && value.fixtureId.length > 0;
}

function isValidSessionReferenceBinding(value: any): value is SessionReferenceBinding {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const hasFingerprint = Object.prototype.hasOwnProperty.call(value, 'fitWorkoutFingerprint');
    const hasFingerprintKind = Object.prototype.hasOwnProperty.call(value, 'fitWorkoutFingerprintKind');
    return isValidSessionSourceRef(value.sessionSource)
        && typeof value.prescriptionHash === 'string' && value.prescriptionHash.length > 0
        && (value.executedDefinition === undefined || ['authored', 'reduced'].includes(value.executedDefinition))
        && (value.occurrenceId === undefined || (typeof value.occurrenceId === 'string' && value.occurrenceId.length > 0))
        && hasFingerprint === hasFingerprintKind
        && (!hasFingerprint || (
            typeof value.fitWorkoutFingerprint === 'string' && value.fitWorkoutFingerprint.length > 0
            && ['semantic_definition', 'index_fallback'].includes(value.fitWorkoutFingerprintKind)
        ));
}

export function validateRecommendation(raw: any): ValidationResult<DailyRecommendation> {
    const errors: ValidationError[] = [];

    if (!raw.userId || typeof raw.userId !== 'string') {
        errors.push({ field: 'userId', message: 'User ID is required' });
    }
    if (!raw.date || !isValidDate(raw.date)) {
        errors.push({ field: 'date', message: 'Date must be a valid date (YYYY-MM-DD)' });
    }
    if (!raw.templateId || typeof raw.templateId !== 'string') {
        errors.push({ field: 'templateId', message: 'Template ID is required' });
    }
    if (!raw.templateTitle || typeof raw.templateTitle !== 'string') {
        errors.push({ field: 'templateTitle', message: 'Template title is required' });
    }
    if (!raw.category || typeof raw.category !== 'string') {
        errors.push({ field: 'category', message: 'Category is required' });
    }
    if (!raw.modality || typeof raw.modality !== 'string') {
        errors.push({ field: 'modality', message: 'Modality is required' });
    }
    const validModes = ['train', 'modify', 'recover'];
    if (!raw.mode || !validModes.includes(raw.mode)) {
        errors.push({ field: 'mode', message: `Mode must be one of: ${validModes.join(', ')}` });
    }
    if (typeof raw.rationale !== 'string') {
        errors.push({ field: 'rationale', message: 'Rationale must be a string' });
    }
    if (raw.schemaVersion !== undefined && ![1, 2, 3, 4].includes(raw.schemaVersion)) {
        errors.push({ field: 'schemaVersion', message: 'Recommendation schema version must be 1, 2, 3, or 4' });
    }
    if (raw.prescription !== undefined) {
        if (typeof raw.prescription !== 'object' || !raw.prescription.workoutId || !Array.isArray(raw.prescription.displayBlocks)) {
            errors.push({ field: 'prescription', message: 'Prescription must include a workout id and display blocks' });
        }
    }
    if (raw.primarySession !== undefined && !isValidSessionReferenceBinding(raw.primarySession)) {
        errors.push({ field: 'primarySession', message: 'primarySession must be a valid source/occurrence/prescription binding' });
    }
    // Bounded to 4, matching firestore.rules' hasValidAdditionalSessions -- the server-side
    // check unrolls per-element validation by index (the rules language has no iteration),
    // and a prior attempt at that with the schema's historical 16-element bound exceeded the
    // emulator's rule-evaluation budget. 4 is a real bound, not a compromise: the systemic-cost
    // ceiling in adjudicateAuthoredSession never admits more than a handful of same-day sessions.
    if (raw.additionalSessions !== undefined && (!Array.isArray(raw.additionalSessions)
        || raw.additionalSessions.length > 4
        || !raw.additionalSessions.every(isValidSessionReferenceBinding))) {
        errors.push({ field: 'additionalSessions', message: 'additionalSessions must contain at most 4 valid bindings' });
    }

    let recommendationAudit: DailyRecommendation['recommendationAudit'] | undefined;
    if (raw.recommendationAudit !== undefined) {
        const audit = raw.recommendationAudit;
        const validStatuses = ['AVAILABLE', 'MISSING', 'INVALID', 'UNAVAILABLE'];
        const validTiers = ['Rest', 'Mobility', 'Easy', 'Moderate', 'Hard'];
        const hasExactKeys = (value: unknown, keys: string[]) => value
            && typeof value === 'object'
            && !Array.isArray(value)
            && Object.keys(value as Record<string, unknown>).length === keys.length
            && keys.every(key => Object.prototype.hasOwnProperty.call(value, key));
        const validDose = (dose: unknown) => hasExactKeys(dose, ['volume', 'intensity'])
            && typeof (dose as Record<string, unknown>).volume === 'number'
            && Number.isFinite((dose as Record<string, number>).volume)
            && (dose as Record<string, number>).volume >= 0
            && (dose as Record<string, number>).volume <= 1
            && typeof (dose as Record<string, unknown>).intensity === 'number'
            && Number.isFinite((dose as Record<string, number>).intensity)
            && (dose as Record<string, number>).intensity >= 0
            && (dose as Record<string, number>).intensity <= 1.2;
        const validExternalPlan = (provenance: unknown) => hasExactKeys(
            provenance,
            ['planId', 'revision', 'sessionId', 'contentHash'],
        )
            && typeof (provenance as Record<string, unknown>).planId === 'string'
            && (provenance as Record<string, string>).planId.length <= 64
            && Number.isInteger((provenance as Record<string, unknown>).revision)
            && (provenance as Record<string, number>).revision >= 1
            && typeof (provenance as Record<string, unknown>).sessionId === 'string'
            && (provenance as Record<string, string>).sessionId.length <= EXTERNAL_PLAN_SESSION_ID_MAX_CHARS
            && typeof (provenance as Record<string, unknown>).contentHash === 'string'
            && (provenance as Record<string, string>).contentHash.length <= 128;
        const validSubjectiveDrift = (drift: unknown) => hasExactKeys(
            drift,
            ['estimatorId', 'estimatorPolicyVersion', 'historyThroughDateExclusive', 'recentRecordedDays', 'longRecordedDays', 'contribution', 'perMetricContributions', 'decisionRelevant'],
        )
            && typeof (drift as Record<string, unknown>).estimatorId === 'string'
            && (drift as Record<string, string>).estimatorId.length > 0
            && typeof (drift as Record<string, unknown>).estimatorPolicyVersion === 'string'
            && (drift as Record<string, string>).estimatorPolicyVersion.length > 0
            && typeof (drift as Record<string, unknown>).historyThroughDateExclusive === 'string'
            && Number.isInteger((drift as Record<string, unknown>).recentRecordedDays)
            && (drift as Record<string, number>).recentRecordedDays >= 0
            && Number.isInteger((drift as Record<string, unknown>).longRecordedDays)
            && (drift as Record<string, number>).longRecordedDays >= 0
            && typeof (drift as Record<string, unknown>).contribution === 'number'
            && Number.isFinite((drift as Record<string, number>).contribution)
            && (drift as Record<string, number>).contribution >= 0
            && typeof (drift as Record<string, unknown>).decisionRelevant === 'boolean'
            && hasExactKeys((drift as Record<string, unknown>).perMetricContributions, ['readiness', 'sleepQuality', 'fatigue', 'soreness', 'mentalStress', 'motivation'])
            && Object.values((drift as Record<string, { perMetricContributions: Record<string, unknown> }>).perMetricContributions)
                .every(value => typeof value === 'number' && Number.isFinite(value) && value >= 0);
        const validExternalRest = (rest: unknown) => {
            if (!rest || typeof rest !== 'object' || Array.isArray(rest)) return false;
            const value = rest as Record<string, unknown>;
            const keys = Object.keys(value);
            return ['planId', 'revision', 'contentHash', 'restDirectiveId', 'date'].every(key => Object.prototype.hasOwnProperty.call(value, key))
                && keys.every(key => ['planId', 'revision', 'contentHash', 'restDirectiveId', 'date', 'overridden'].includes(key))
                && typeof value.planId === 'string' && value.planId.length <= 64
                && Number.isInteger(value.revision) && (value.revision as number) >= 1
                && typeof value.contentHash === 'string' && value.contentHash.length <= 128
                && typeof value.restDirectiveId === 'string' && value.restDirectiveId.length <= 64
                && typeof value.date === 'string' && isValidDate(value.date)
                && (value.overridden === undefined || value.overridden === true);
        };
        const validObservationBundleRef = (ref: unknown) => hasExactKeys(
            ref,
            ['id', 'provider', 'transport', 'revision', 'sourcePayloadHash', 'lineageKey'],
        )
            && ['id', 'provider', 'transport', 'sourcePayloadHash', 'lineageKey']
                .every(key => typeof (ref as Record<string, unknown>)[key] === 'string'
                    && ((ref as Record<string, string>)[key]).length > 0)
            && Number.isInteger((ref as Record<string, unknown>).revision)
            && (ref as Record<string, number>).revision >= 1;
        const validIdentityDecision = (identity: unknown) => {
            if (!hasExactKeys(identity, [
                'identityAssessmentId', 'automaticStatus', 'effectiveStatus', 'reviewEventId',
                'identityPolicyVersion', 'featureSchemaVersion', 'passportVersion', 'sharedBundleRef',
                'anchorBundleRefs', 'selectedEffectiveSource', 'fallbackReason',
            ])) return false;
            const value = identity as Record<string, any>;
            const statuses = ['USER', 'NOT_USER', 'UNCERTAIN'];
            const selected = value.selectedEffectiveSource;
            const selectedValid = selected === null || (
                hasExactKeys(selected, ['provider', 'transport'])
                && typeof selected.provider === 'string' && selected.provider.length > 0
                && typeof selected.transport === 'string' && selected.transport.length > 0
            );
            const anchorsValid = Array.isArray(value.anchorBundleRefs)
                && value.anchorBundleRefs.every(validObservationBundleRef);
            return typeof value.identityAssessmentId === 'string' && value.identityAssessmentId.length > 0
                && statuses.includes(value.automaticStatus)
                && statuses.includes(value.effectiveStatus)
                && (value.reviewEventId === null || (typeof value.reviewEventId === 'string' && value.reviewEventId.length > 0))
                && typeof value.identityPolicyVersion === 'string' && value.identityPolicyVersion.length > 0
                && typeof value.featureSchemaVersion === 'string' && value.featureSchemaVersion.length > 0
                && (value.passportVersion === null || (typeof value.passportVersion === 'string' && value.passportVersion.length > 0))
                && validObservationBundleRef(value.sharedBundleRef)
                && anchorsValid
                && selectedValid
                && (value.fallbackReason === null
                    || (typeof value.fallbackReason === 'string' && isKnownIdentityReasonCode(value.fallbackReason)))
                && (value.automaticStatus === value.effectiveStatus || value.reviewEventId !== null)
                && (value.anchorBundleRefs.length > 0 || value.fallbackReason === 'ANCHOR_MISSING')
                && (value.effectiveStatus === 'USER'
                    || selected === null
                    || selected.provider !== value.sharedBundleRef.provider
                    || selected.transport !== value.sharedBundleRef.transport);
        };
        const validAthleteEvidenceLineage = audit.athleteEvidenceLineage === undefined || (
            Array.isArray(audit.athleteEvidenceLineage)
            && audit.athleteEvidenceLineage.length <= 16
            && audit.athleteEvidenceLineage.every((ref: any) => hasExactKeys(
                ref, ['recordId', 'version', 'domain', 'refinementType', 'baseKnowledgeClaimId'],
            )
                && typeof ref.recordId === 'string' && ref.recordId.length > 0
                && Number.isInteger(ref.version) && ref.version >= 1
                && typeof ref.domain === 'string' && ref.domain.length > 0
                && typeof ref.refinementType === 'string' && ref.refinementType.length > 0
                && typeof ref.baseKnowledgeClaimId === 'string' && ref.baseKnowledgeClaimId.length > 0)
            && new Set(audit.athleteEvidenceLineage.map((ref: any) => ref.recordId)).size
                === audit.athleteEvidenceLineage.length
        );
        const validKnowledgeLineage = audit.knowledgeLineage === undefined || (
            Array.isArray(audit.knowledgeLineage)
            && audit.knowledgeLineage.length <= 64
            && audit.knowledgeLineage.every((ref: any) => hasExactKeys(ref, ['claimId', 'version'])
                && typeof ref.claimId === 'string' && ref.claimId.length > 0
                && Number.isInteger(ref.version) && ref.version >= 1)
            && new Set(audit.knowledgeLineage.map((ref: any) => ref.claimId)).size === audit.knowledgeLineage.length
        );
        const validDecisionContext = audit.decisionContext === undefined || (
            audit.decisionContext && typeof audit.decisionContext === 'object'
            && hasExactKeys(audit.decisionContext, ['path', 'revision', 'contentHash'])
            && typeof audit.decisionContext.path === 'string' && audit.decisionContext.path.length > 0
            && Number.isSafeInteger(audit.decisionContext.revision) && audit.decisionContext.revision >= 1
            && typeof audit.decisionContext.contentHash === 'string' && /^[a-f0-9]{64}$/.test(audit.decisionContext.contentHash)
        );
        const validAudit = hasExactKeys(audit, ['policyVersion', 'evaluatedAt', 'decisionContextRevision', 'decisionContext', 'safetyStatus', 'history', 'envelope', 'plannedDose', 'executionDose', 'candidateScores', 'droppedContributorObjectives', 'externalPlan', 'externalRest', 'authoredOccurrence', 'primarySession', 'additionalSessions', 'subjectiveDrift', 'identityDecision', 'knowledgeLineage', 'athleteEvidenceLineage', 'development', 'season'].filter(key => audit?.[key] !== undefined))
            && typeof audit.policyVersion === 'string'
            && typeof audit.evaluatedAt === 'string'
            && typeof audit.decisionContextRevision === 'string'
            && validDecisionContext
            && (audit.development === undefined || isValidDevelopmentTrace(audit.development))
            && (audit.season === undefined || isValidSeasonTrace(audit.season))
            && audit.safetyStatus === 'complete'
            && hasExactKeys(audit.history, ['completedEventCount', 'unmatchedEventCount', 'sourceStatuses'])
            && Number.isInteger(audit.history.completedEventCount) && audit.history.completedEventCount >= 0
            && Number.isInteger(audit.history.unmatchedEventCount) && audit.history.unmatchedEventCount >= 0
            && hasExactKeys(audit.history.sourceStatuses, ['activities', 'recommendations', 'manualTraining'])
            && ['activities', 'recommendations', 'manualTraining'].every(key => validStatuses.includes(audit.history.sourceStatuses[key]))
            && hasExactKeys(audit.envelope, ['safetyRestrictedModalityCount', 'planMaxAllowableTier'])
            && Number.isInteger(audit.envelope.safetyRestrictedModalityCount) && audit.envelope.safetyRestrictedModalityCount >= 0
            && validTiers.includes(audit.envelope.planMaxAllowableTier)
            && (audit.plannedDose === undefined || validDose(audit.plannedDose))
            && (audit.executionDose === undefined || validDose(audit.executionDose))
            && (audit.externalPlan === undefined || validExternalPlan(audit.externalPlan))
            && (audit.externalRest === undefined || validExternalRest(audit.externalRest))
            && (audit.subjectiveDrift === undefined || validSubjectiveDrift(audit.subjectiveDrift))
            && (audit.identityDecision === undefined || validIdentityDecision(audit.identityDecision))
            && (audit.primarySession === undefined || isValidSessionReferenceBinding(audit.primarySession))
            && (audit.additionalSessions === undefined || (Array.isArray(audit.additionalSessions)
                && audit.additionalSessions.length <= 4
                && audit.additionalSessions.every(isValidSessionReferenceBinding)))
            && Array.isArray(audit.candidateScores)
            // firestore.rules (hasValidRecommendationAudit) caps candidateScores at 64
            // entries -- mirrored here so an oversized catalog fails validation locally
            // with a clear message instead of surfacing as an opaque permission-denied.
            && audit.candidateScores.length <= 64
            && audit.candidateScores.every((candidate: any) => {
                if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return false;
                const candidateKeys = Object.keys(candidate);
                const allowedCandidateKeys = ['templateId', 'utilityScore', 'excludedReasons', 'benefitScore', 'costPenalty'];
                return ['templateId', 'utilityScore', 'excludedReasons'].every(key => Object.prototype.hasOwnProperty.call(candidate, key))
                    && candidateKeys.every(key => allowedCandidateKeys.includes(key))
                    && typeof candidate.templateId === 'string'
                    && typeof candidate.utilityScore === 'number' && Number.isFinite(candidate.utilityScore)
                    && Array.isArray(candidate.excludedReasons) && candidate.excludedReasons.every((reason: any) => typeof reason === 'string')
                    && (candidate.benefitScore === undefined || (typeof candidate.benefitScore === 'number' && Number.isFinite(candidate.benefitScore)))
                    && (candidate.costPenalty === undefined || (typeof candidate.costPenalty === 'number' && Number.isFinite(candidate.costPenalty)));
            })
            && (audit.authoredOccurrence === undefined || (
                hasExactKeys(audit.authoredOccurrence, ['occurrenceId', 'decision'])
                && typeof audit.authoredOccurrence.occurrenceId === 'string'
                && audit.authoredOccurrence.occurrenceId.length <= 128
                && ['proceed', 'scale'].includes(audit.authoredOccurrence.decision)))
            && (audit.droppedContributorObjectives === undefined
                || (Array.isArray(audit.droppedContributorObjectives)
                    && audit.droppedContributorObjectives.length <= 64
                    && audit.droppedContributorObjectives.every((objective: any) => hasExactKeys(
                        objective, ['eventId', 'eventTitle', 'objectiveKey', 'reason', 'message', 'date'],
                    )
                        && typeof objective.eventId === 'string'
                        && typeof objective.eventTitle === 'string'
                        && typeof objective.objectiveKey === 'string'
                        && typeof objective.reason === 'string'
                        && typeof objective.message === 'string'
                        && typeof objective.date === 'string')))
            && validKnowledgeLineage
            && validAthleteEvidenceLineage;
        if (!validAudit) {
            errors.push({ field: 'recommendationAudit', message: 'Recommendation audit has an invalid shape' });
        } else {
            recommendationAudit = audit as DailyRecommendation['recommendationAudit'];
        }
    }
    if ((raw.schemaVersion === 3 || raw.schemaVersion === 4) && !recommendationAudit) {
        errors.push({ field: 'recommendationAudit', message: `Schema version ${raw.schemaVersion} requires a recommendation audit` });
    }
    if (raw.schemaVersion === 4 && !Array.isArray(recommendationAudit?.knowledgeLineage)) {
        errors.push({ field: 'recommendationAudit.knowledgeLineage', message: 'Schema version 4 requires recommendation knowledge lineage' });
    }
    if (recommendationAudit?.decisionContext) {
        if (!Number.isSafeInteger(raw.revision) || raw.revision < 1) {
            errors.push({ field: 'recommendationAudit.decisionContext', message: 'Decision context requires an explicit positive recommendation revision' });
        } else {
            const contextRevision = raw.revision;
            const expectedPath = `users/${raw.userId}/daily_recommendations/${raw.date}/decision_contexts/${contextRevision}`;
            if (recommendationAudit.decisionContext.revision !== contextRevision
                || recommendationAudit.decisionContext.path !== expectedPath) {
                errors.push({ field: 'recommendationAudit.decisionContext', message: 'Decision context must bind this user, date, and recommendation revision' });
            }
        }
    }

    if (raw.revision !== undefined) {
        if (!Number.isInteger(raw.revision) || raw.revision < 1) {
            errors.push({ field: 'revision', message: 'Revision must be a positive integer' });
        }
    }

    if (errors.length > 0) {
        return { isValid: false, errors };
    }

    const existingAdherence = raw.adherence ?? {};
    let adjustment = undefined;
    if (raw.adjustment && typeof raw.adjustment === 'object') {
        adjustment = {
            direction: raw.adjustment.direction,
            tier: raw.adjustment.tier,
            originalTemplateId: raw.adjustment.originalTemplateId,
            originalTemplateTitle: raw.adjustment.originalTemplateTitle,
            adjustedDoseLabel: raw.adjustment.adjustedDoseLabel,
            athleteReason: raw.adjustment.athleteReason,
            rationale: raw.adjustment.rationale
        };
    }

    const recommendation: DailyRecommendation = {
        userId: raw.userId,
        date: raw.date,
        templateId: raw.templateId,
        templateTitle: raw.templateTitle,
        category: raw.category,
        modality: raw.modality,
        mode: raw.mode,
        rationale: raw.rationale,
        schemaVersion: raw.schemaVersion ?? (recommendationAudit
            ? (Array.isArray(recommendationAudit.knowledgeLineage) ? 4 : 3)
            : (raw.prescription ? 2 : 1)),
        ...(raw.revision !== undefined ? { revision: raw.revision } : {}),
        createdAt: raw.createdAt || new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        ...(raw.prescription ? { prescription: raw.prescription } : {}),
        ...(raw.primarySession ? { primarySession: raw.primarySession } : {}),
        ...(raw.additionalSessions && Array.isArray(raw.additionalSessions) ? { additionalSessions: raw.additionalSessions } : {}),
        ...(adjustment ? { adjustment } : {}),
        ...(recommendationAudit ? { recommendationAudit } : {}),
        adherence: {
            respondedAt: existingAdherence.respondedAt ?? null,
            followed: existingAdherence.followed ?? null,
            actualModality: normalizeEmptyToNull(existingAdherence.actualModality),
            actualDurationMin: existingAdherence.actualDurationMin ?? null,
            skipped: existingAdherence.skipped ?? false,
            notes: normalizeEmptyToNull(existingAdherence.notes)
        }
    };

    return { isValid: true, data: recommendation, errors: [] };
}

/** Validates just the adherence-answer payload (a merge-patch onto an existing
 *  DailyRecommendation doc, not a full document). */
export function validateAdherenceUpdate(raw: any): ValidationResult<DailyRecommendation['adherence']> {
    const errors: ValidationError[] = [];

    if (typeof raw.followed !== 'boolean') {
        errors.push({ field: 'followed', message: 'followed must be a boolean' });
    }
    if (raw.skipped !== undefined && typeof raw.skipped !== 'boolean') {
        errors.push({ field: 'skipped', message: 'skipped must be a boolean' });
    }
    if (raw.actualDurationMin !== undefined && raw.actualDurationMin !== null) {
        if (typeof raw.actualDurationMin !== 'number' || raw.actualDurationMin < 0) {
            errors.push({ field: 'actualDurationMin', message: 'actualDurationMin must be a non-negative number' });
        }
    }
    if (raw.actualModality !== undefined && raw.actualModality !== null && typeof raw.actualModality !== 'string') {
        errors.push({ field: 'actualModality', message: 'actualModality must be a string' });
    }
    if (raw.notes !== undefined && raw.notes !== null && typeof raw.notes !== 'string') {
        errors.push({ field: 'notes', message: 'notes must be a string' });
    }

    if (errors.length > 0) {
        return { isValid: false, errors };
    }

    const adherence: DailyRecommendation['adherence'] = {
        respondedAt: new Date().toISOString(),
        followed: raw.followed,
        actualModality: normalizeEmptyToNull(raw.actualModality),
        actualDurationMin: raw.actualDurationMin ?? null,
        skipped: raw.skipped ?? false,
        notes: normalizeEmptyToNull(raw.notes)
    };

    return { isValid: true, data: adherence, errors: [] };
}

export function validateAuthoredPlanBlock(raw: any): ValidationResult<AuthoredPlanBlock> {
    const errors: ValidationError[] = [];
    if (!raw.userId || typeof raw.userId !== 'string') errors.push({ field: 'userId', message: 'User ID is required' });
    if (raw.phase !== 'travel') errors.push({ field: 'phase', message: 'Only explicit travel blocks are supported' });
    if (!isValidDate(raw.startDate) || !isValidDate(raw.endDate) || raw.startDate > raw.endDate) errors.push({ field: 'dates', message: 'Travel block dates must be valid and ordered' });
    if (typeof raw.volumeScale !== 'number' || !Number.isFinite(raw.volumeScale) || raw.volumeScale < 0 || raw.volumeScale > 1) errors.push({ field: 'volumeScale', message: 'Volume scale must be between 0 and 1' });
    if (typeof raw.intensityScale !== 'number' || !Number.isFinite(raw.intensityScale) || raw.intensityScale < 0 || raw.intensityScale > 1) errors.push({ field: 'intensityScale', message: 'Intensity scale must be between 0 and 1' });
    if (raw.eventId !== undefined && raw.eventId !== null && typeof raw.eventId !== 'string') errors.push({ field: 'eventId', message: 'Event ID must be a string or empty' });
    if (errors.length > 0) return { isValid: false, errors };
    const now = new Date().toISOString();
    return { isValid: true, errors: [], data: {
        id: typeof raw.id === 'string' ? raw.id : '', userId: raw.userId, phase: 'travel', startDate: raw.startDate, endDate: raw.endDate,
        volumeScale: raw.volumeScale, intensityScale: raw.intensityScale, ...(raw.eventId ? { eventId: raw.eventId } : {}),
        createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : now, updatedAt: now,
    } };
}

const SCHEDULE_OVERLAY_CATEGORIES: ScheduleOverlayCategory[] = [
    'active_sport', 'sedentary_rest', 'high_step_walking', 'limited_availability',
];
const SCHEDULE_OVERLAY_SPORTS: ScheduleOverlaySport[] = [
    'skiing', 'volleyball', 'hiking', 'court_sport', 'field_sport', 'general',
];

export function validateScheduleOverlay(raw: any): ValidationResult<ScheduleOverlay> {
    const errors: ValidationError[] = [];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return { isValid: false, errors: [{ field: 'scheduleOverlay', message: 'Overlay must be an object' }] };
    }
    if (!raw.userId || typeof raw.userId !== 'string') {
        errors.push({ field: 'userId', message: 'User ID is required' });
    }
    if (!raw.title || typeof raw.title !== 'string' || raw.title.trim().length === 0 || raw.title.length > 200) {
        errors.push({ field: 'title', message: 'Title must be a non-empty string up to 200 characters' });
    }
    if (!SCHEDULE_OVERLAY_CATEGORIES.includes(raw.category)) {
        errors.push({ field: 'category', message: `Invalid category: ${raw.category}` });
    }
    if (raw.sport !== undefined && raw.sport !== null && !SCHEDULE_OVERLAY_SPORTS.includes(raw.sport)) {
        errors.push({ field: 'sport', message: `Invalid sport: ${raw.sport}` });
    }
    if (!isValidDate(raw.startDate) || !isValidDate(raw.endDate) || raw.startDate > raw.endDate) {
        errors.push({ field: 'dates', message: 'Overlay dates must be valid and start date must not be after end date' });
    }
    if (typeof raw.dailyAvailabilityMinutes !== 'number' || !Number.isFinite(raw.dailyAvailabilityMinutes) || raw.dailyAvailabilityMinutes < 0 || raw.dailyAvailabilityMinutes > 1440) {
        errors.push({ field: 'dailyAvailabilityMinutes', message: 'Daily availability minutes must be in [0, 1440]' });
    }
    if (typeof raw.volumeScale !== 'number' || !Number.isFinite(raw.volumeScale) || raw.volumeScale < 0 || raw.volumeScale > 1) {
        errors.push({ field: 'volumeScale', message: 'Volume scale must be between 0 and 1' });
    }
    if (typeof raw.intensityScale !== 'number' || !Number.isFinite(raw.intensityScale) || raw.intensityScale < 0 || raw.intensityScale > 1) {
        errors.push({ field: 'intensityScale', message: 'Intensity scale must be between 0 and 1' });
    }

    const expectedCost = raw.expectedCost;
    if (!expectedCost || typeof expectedCost !== 'object' || Array.isArray(expectedCost)) {
        errors.push({ field: 'expectedCost', message: 'expectedCost must be a WorkoutCostProfile object' });
    } else {
        const costAxes = ['systemic', 'cardiovascular', 'lowerBody', 'upperBody', 'impactTissue', 'neuromuscular'] as const;
        for (const axis of costAxes) {
            const val = expectedCost[axis];
            if (val !== undefined && (typeof val !== 'number' || !Number.isFinite(val) || val < 0 || val > 1)) {
                errors.push({ field: `expectedCost.${axis}`, message: `${axis} cost must be in [0, 1]` });
            }
        }
    }

    if (raw.equipment !== undefined && raw.equipment !== null) {
        if (!Array.isArray(raw.equipment) || raw.equipment.some((item: unknown) => typeof item !== 'string' || item.length > 50)) {
            errors.push({ field: 'equipment', message: 'Equipment must be an array of strings' });
        }
    }

    if (raw.environment !== undefined && raw.environment !== null && !['indoor', 'outdoor', 'either'].includes(raw.environment)) {
        errors.push({ field: 'environment', message: 'Environment must be indoor, outdoor, or either' });
    }

    if (errors.length > 0) return { isValid: false, errors };

    const now = new Date().toISOString();
    const cleanCost: WorkoutCostProfile = {
        systemic: expectedCost.systemic ?? 0,
        cardiovascular: expectedCost.cardiovascular ?? 0,
        lowerBody: expectedCost.lowerBody ?? 0,
        upperBody: expectedCost.upperBody ?? 0,
        impactTissue: expectedCost.impactTissue ?? 0,
        neuromuscular: expectedCost.neuromuscular ?? 0,
    };

    return {
        isValid: true,
        errors: [],
        data: {
            id: typeof raw.id === 'string' ? raw.id : '',
            userId: raw.userId,
            title: raw.title.trim(),
            category: raw.category,
            ...(raw.sport ? { sport: raw.sport } : {}),
            startDate: raw.startDate,
            endDate: raw.endDate,
            dailyAvailabilityMinutes: raw.dailyAvailabilityMinutes,
            volumeScale: raw.volumeScale,
            intensityScale: raw.intensityScale,
            expectedCost: cleanCost,
            ...(Array.isArray(raw.equipment) ? { equipment: raw.equipment } : {}),
            ...(raw.environment ? { environment: raw.environment } : {}),
            ...(typeof raw.notes === 'string' && raw.notes.trim().length > 0 ? { notes: raw.notes.trim() } : {}),
            createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : now,
            updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : now,
        },
    };
}

const TRAINING_INTENT_PROFILE_KEYS = [
    'userId', 'planningMode', 'priorities', 'weeklyCommitment', 'organizationPreference',
    'schemaVersion', 'createdAt', 'updatedAt',
] as const;
/** Optional profile fields: allowed but never required (absent = default). */
const OPTIONAL_TRAINING_INTENT_PROFILE_KEYS = ['capabilityMaintenance'] as const;
export const ATHLETIC_CAPABILITY_KEYS: readonly AthleticCapabilityKey[] = [
    'linear_speed_skill', 'acceleration_deceleration', 'multidirectional_change_of_direction', 'sport_skill',
];

function capabilityMaintenanceErrors(raw: unknown): ValidationError[] {
    const field = 'capabilityMaintenance';
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [{ field, message: 'Capability maintenance must be an object' }];
    const value = raw as Record<string, unknown>;
    const keys = Object.keys(value);
    if (keys.length !== 2 || !keys.includes('enabled') || !keys.includes('capabilities')) {
        return [{ field, message: 'Capability maintenance must contain exactly enabled and capabilities' }];
    }
    const errors: ValidationError[] = [];
    if (typeof value.enabled !== 'boolean') errors.push({ field, message: 'enabled must be a boolean' });
    const capabilities = value.capabilities;
    if (!Array.isArray(capabilities)
        || capabilities.some(item => !ATHLETIC_CAPABILITY_KEYS.includes(item as AthleticCapabilityKey))
        || new Set(capabilities).size !== capabilities.length) {
        errors.push({ field, message: 'capabilities must be unique supported values' });
    } else if (value.enabled === true && capabilities.length === 0) {
        errors.push({ field, message: 'An enabled capability maintenance preference needs at least one capability' });
    }
    return errors;
}
const TRAINING_PRIORITIES: TrainingPriority[] = [
    'health', 'balanced_performance', 'endurance', 'strength_muscle', 'speed_power', 'sport_readiness',
];

/** Strict boundary for `users/{userId}/training_intent/profile`. Per-day duration and
 * execution preferences intentionally remain validated by `validatePreferences`. */
export function validateTrainingIntentProfile(raw: any): ValidationResult<TrainingIntentProfile> {
    const errors: ValidationError[] = [];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { isValid: false, errors: [{ field: 'profile', message: 'Profile must be an object' }] };
    const keys = Object.keys(raw);
    const extra = keys.filter(key => !(TRAINING_INTENT_PROFILE_KEYS as readonly string[]).includes(key)
        && !(OPTIONAL_TRAINING_INTENT_PROFILE_KEYS as readonly string[]).includes(key));
    const missing = TRAINING_INTENT_PROFILE_KEYS.filter(key => !(key in raw));
    if (extra.length) errors.push({ field: 'profile', message: `Unrecognized profile field(s): ${extra.join(', ')}` });
    if (missing.length) errors.push({ field: 'profile', message: `Missing profile field(s): ${missing.join(', ')}` });
    if (typeof raw.userId !== 'string' || !raw.userId) errors.push({ field: 'userId', message: 'User ID is required' });
    if (!(['evergreen', 'event_directed', 'externally_planned'] as PlanningMode[]).includes(raw.planningMode)) {
        errors.push({ field: 'planningMode', message: 'Planning mode must be evergreen, event_directed or externally_planned' });
    }
    if (!Array.isArray(raw.priorities) || raw.priorities.some((priority: unknown) => !TRAINING_PRIORITIES.includes(priority as TrainingPriority))
        || new Set(raw.priorities).size !== raw.priorities.length) {
        errors.push({ field: 'priorities', message: 'Priorities must be unique supported values' });
    }
    const commitment = raw.weeklyCommitment;
    if (!commitment || typeof commitment !== 'object' || Array.isArray(commitment)
        || Object.keys(commitment).length !== 3 || !['minSessions', 'targetSessions', 'maxSessions'].every(key => key in commitment)) {
        errors.push({ field: 'weeklyCommitment', message: 'Weekly commitment must contain exactly minSessions, targetSessions and maxSessions' });
    } else {
        const values = [commitment.minSessions, commitment.targetSessions, commitment.maxSessions];
        if (values.some(value => !Number.isInteger(value) || value < 1 || value > 14)
            || commitment.minSessions > commitment.targetSessions || commitment.targetSessions > commitment.maxSessions) {
            errors.push({ field: 'weeklyCommitment', message: 'Session counts must be integers 1..14 with min <= target <= max' });
        }
    }
    if (raw.organizationPreference !== 'auto') errors.push({ field: 'organizationPreference', message: 'Only auto organization is supported' });
    if ('capabilityMaintenance' in raw) errors.push(...capabilityMaintenanceErrors(raw.capabilityMaintenance));
    if (!Number.isInteger(raw.schemaVersion) || raw.schemaVersion < 1) errors.push({ field: 'schemaVersion', message: 'Schema version must be a positive integer' });
    if (typeof raw.createdAt !== 'string' || typeof raw.updatedAt !== 'string') errors.push({ field: 'timestamps', message: 'createdAt and updatedAt must be strings' });
    if (errors.length > 0) return { isValid: false, errors };
    return { isValid: true, errors: [], data: raw as TrainingIntentProfile };
}

// --- Externally-authored plans (ADR-0019, Phase 8.1) ---

const EXTERNAL_MODALITIES: ExternalSessionModality[] = ['cycling', 'running', 'swimming', 'strength', 'field', 'mobility', 'cross_training'];
const EXTERNAL_INTENSITIES: ExternalSessionIntensity[] = ['recovery', 'easy', 'moderate', 'hard', 'max'];
const EXTERNAL_PRIORITIES: ExternalSessionPriority[] = ['key', 'supporting', 'optional'];
const EXTERNAL_FLEXIBILITY: ExternalPlacementFlexibility[] = ['fixed', 'preferred', 'any_day'];
const EXTERNAL_IF_MISSED: ExternalIfMissed[] = ['drop', 'reschedule_within_week', 'carry_forward'];
/** Exported for `sessions/externalPlanV3.ts`'s `restDays` validator, which reuses the same
 * weekday vocabulary as session placement (ADR-0035). */
export const EXTERNAL_WEEKDAYS: ExternalWeekday[] = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
const EXTERNAL_EQUIPMENT: EquipmentKey[] = ['free_weights', 'cable_machine', 'treadmill', 'indoor_bike', 'pullup_bar', 'outdoor_bike', 'swim_access'];
const EXTERNAL_ENVIRONMENTS: TrainingEnvironment[] = ['indoor', 'outdoor', 'either'];
const EXTERNAL_OBJECTIVES: ObjectiveKey[] = [
    'threshold_quality', 'surge_repeatability', 'zone2_aerobic', 'strength_maintenance',
    'strength_development', 'race_specific_endurance', 'vo2_max',
];

/** Bounds from the published contract: they keep the placement overlay a single small
 * read and reject a runaway generation rather than storing it. */
export const EXTERNAL_PLAN_MAX_WEEKS = 26;
export const EXTERNAL_PLAN_MAX_SESSIONS = 120;
/** #945: the persisted identity bound for an external-plan session id. The recommendation
 * audit's `externalPlan.sessionId` and the `session_occurrences` rules (`externalPlanRef`)
 * both cap it here, so a longer id can be imported but never adjudicated. Enforced at the
 * import boundary only (`validateExternalPlanImport`); stored revisions stay readable. */
export const EXTERNAL_PLAN_SESSION_ID_MAX_CHARS = 64;

const PLAN_KEYS = ['schema', 'planId', 'revision', 'title', 'startDate', 'weekCount', 'notes', 'sessions'];
const SESSION_KEYS = ['id', 'title', 'priority', 'placement', 'gating', 'objectives', 'prescription', 'scaling', 'isEvent'];
const PLACEMENT_KEYS = ['week', 'preferredDay', 'flexibility', 'ifMissed'];
const GATING_KEYS = ['modality', 'intensity', 'durationMin', 'durationMax', 'environment', 'equipment'];
const SCALING_KEYS = ['reducible', 'reducedSummary', 'reducedDurationMin', 'minimumUsefulDurationMin', 'fallback'];
const STEP_KEYS = ['name', 'target', 'durationMin', 'durationSec', 'repeat', 'recoveryMin', 'recoverySec', 'sets', 'setRecoveryMin', 'setRecoverySec', 'notes'];

/** Exported for `sessions/externalPlanV3.ts`'s `restDays` validator (ADR-0035). */
export function unknownKeys(raw: Record<string, unknown>, allowed: string[]): string[] {
    return Object.keys(raw).filter(key => !allowed.includes(key));
}

/** Exported for `sessions/externalPlanV3.ts`'s `restDays` validator (ADR-0035). */
export function isPositiveInt(value: unknown, min: number, max: number): boolean {
    return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

/** Monday-based weeks: the contract requires it so week/day placement resolves to real
 * dates without the authoring AI doing calendar arithmetic (D-RELDATE). */
function isMonday(date: string): boolean {
    const [year, month, day] = date.split('-').map(Number);
    return new Date(Date.UTC(year, month - 1, day)).getUTCDay() === 1;
}

function validateExternalStep(raw: any, path: string, errors: ValidationError[]): void {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        errors.push({ field: path, message: 'Step must be an object' });
        return;
    }
    const extra = unknownKeys(raw, STEP_KEYS);
    if (extra.length) errors.push({ field: path, message: `Unrecognized step field(s): ${extra.join(', ')}` });
    if (typeof raw.name !== 'string' || !raw.name) errors.push({ field: `${path}.name`, message: 'Step name is required' });

    // Minutes XOR seconds, on each of the three duration pairs. Accepting both would make
    // the effective duration ambiguous. If an authoring AI provides fractional minutes
    // (e.g. 0.33 for 20s or 0.5 for 30s), auto-normalize it to seconds so the import is
    // resilient without losing second-granularity.
    for (const [minKey, secKey] of [['durationMin', 'durationSec'], ['recoveryMin', 'recoverySec'], ['setRecoveryMin', 'setRecoverySec']]) {
        const hasMin = raw[minKey] !== undefined;
        const hasSec = raw[secKey] !== undefined;
        if (hasMin && hasSec) errors.push({ field: `${path}.${minKey}`, message: `Use ${minKey} or ${secKey}, not both` });
        if (hasMin && !hasSec) {
            if (typeof raw[minKey] === 'number' && raw[minKey] > 0 && raw[minKey] <= 600) {
                if (!Number.isInteger(raw[minKey])) {
                    const coercedSec = Math.round(raw[minKey] * 60);
                    if (coercedSec >= 1 && coercedSec <= 36000) {
                        raw[secKey] = coercedSec;
                        delete raw[minKey];
                    } else {
                        errors.push({ field: `${path}.${minKey}`, message: 'Duration must resolve to 1-36000 seconds' });
                    }
                }
            } else {
                errors.push({ field: `${path}.${minKey}`, message: 'Minutes must be a positive number 1-600' });
            }
        }
        if (hasSec && !isPositiveInt(raw[secKey], 1, 36000)) errors.push({ field: `${path}.${secKey}`, message: 'Seconds must be a whole number 1-36000' });
    }
    for (const key of ['repeat', 'sets']) {
        if (raw[key] !== undefined && !isPositiveInt(raw[key], 1, 200)) {
            errors.push({ field: `${path}.${key}`, message: `${key} must be a whole number 1-200` });
        }
    }
    for (const key of ['target', 'notes']) {
        if (raw[key] !== undefined && typeof raw[key] !== 'string') errors.push({ field: `${path}.${key}`, message: `${key} must be a string` });
    }
}

/**
 * Everything about an external-plan session that has no equivalent in `SessionDefinition`
 * and so is shared, unchanged, between v1 (`prescription`) and v2 (`definition`) sessions:
 * scheduling, hard-gate feasibility, priority, and event reconciliation (M3.6). Does not
 * check `raw`'s own top-level unknown-key set or its content field (`prescription`/
 * `definition`) -- each schema version's own validator does that with its own allow-list.
 * Exported for `sessions/externalPlanV2.ts`'s v2 validator to reuse.
 */
export function validateExternalSessionEnvelope(raw: any, index: number, weekCount: number, errors: ValidationError[]): void {
    const path = `sessions[${index}]`;
    if (typeof raw.id !== 'string' || !raw.id) errors.push({ field: `${path}.id`, message: 'Session id is required' });
    if (typeof raw.title !== 'string' || !raw.title) errors.push({ field: `${path}.title`, message: 'Session title is required' });
    if (!EXTERNAL_PRIORITIES.includes(raw.priority)) errors.push({ field: `${path}.priority`, message: 'Unsupported priority' });
    if (raw.isEvent !== undefined && typeof raw.isEvent !== 'boolean') errors.push({ field: `${path}.isEvent`, message: 'isEvent must be a boolean' });

    const placement = raw.placement;
    if (!placement || typeof placement !== 'object' || Array.isArray(placement)) {
        errors.push({ field: `${path}.placement`, message: 'Placement is required' });
    } else {
        const placementExtra = unknownKeys(placement, PLACEMENT_KEYS);
        if (placementExtra.length) errors.push({ field: `${path}.placement`, message: `Unrecognized placement field(s): ${placementExtra.join(', ')}` });
        if (!isPositiveInt(placement.week, 1, weekCount)) errors.push({ field: `${path}.placement.week`, message: `Week must be 1-${weekCount}` });
        if (placement.preferredDay !== undefined && !EXTERNAL_WEEKDAYS.includes(placement.preferredDay)) {
            errors.push({ field: `${path}.placement.preferredDay`, message: 'Unsupported weekday' });
        }
        if (!EXTERNAL_FLEXIBILITY.includes(placement.flexibility)) errors.push({ field: `${path}.placement.flexibility`, message: 'Unsupported flexibility' });
        if (!EXTERNAL_IF_MISSED.includes(placement.ifMissed)) errors.push({ field: `${path}.placement.ifMissed`, message: 'Unsupported ifMissed' });
        if (placement.flexibility === 'fixed' && placement.preferredDay === undefined) {
            errors.push({ field: `${path}.placement`, message: 'A fixed session must name a preferredDay' });
        }
        // D-EVENT: an event does not move, so it must be pinned to a day.
        if (raw.isEvent === true && (placement.flexibility !== 'fixed' || placement.preferredDay === undefined)) {
            errors.push({ field: `${path}.placement`, message: 'An event session must be fixed with a preferredDay' });
        }
    }

    const gating = raw.gating;
    if (!gating || typeof gating !== 'object' || Array.isArray(gating)) {
        errors.push({ field: `${path}.gating`, message: 'Gating is required' });
    } else {
        const gatingExtra = unknownKeys(gating, GATING_KEYS);
        if (gatingExtra.length) errors.push({ field: `${path}.gating`, message: `Unrecognized gating field(s): ${gatingExtra.join(', ')}` });
        if (!EXTERNAL_MODALITIES.includes(gating.modality)) errors.push({ field: `${path}.gating.modality`, message: 'Unsupported modality' });
        if (!EXTERNAL_INTENSITIES.includes(gating.intensity)) errors.push({ field: `${path}.gating.intensity`, message: 'Unsupported intensity' });
        if (!EXTERNAL_ENVIRONMENTS.includes(gating.environment)) errors.push({ field: `${path}.gating.environment`, message: 'Unsupported environment' });
        if (!isPositiveInt(gating.durationMin, 5, 360)) errors.push({ field: `${path}.gating.durationMin`, message: 'durationMin must be 5-360 whole minutes' });
        if (!isPositiveInt(gating.durationMax, 5, 360)) errors.push({ field: `${path}.gating.durationMax`, message: 'durationMax must be 5-360 whole minutes' });
        if (isPositiveInt(gating.durationMin, 5, 360) && isPositiveInt(gating.durationMax, 5, 360) && gating.durationMin > gating.durationMax) {
            errors.push({ field: `${path}.gating`, message: 'durationMin must not exceed durationMax' });
        }
        if (!Array.isArray(gating.equipment) || gating.equipment.some((item: unknown) => !EXTERNAL_EQUIPMENT.includes(item as EquipmentKey))) {
            errors.push({ field: `${path}.gating.equipment`, message: 'Equipment must be a list of supported keys' });
        }
    }

    if (raw.objectives !== undefined) {
        if (!Array.isArray(raw.objectives) || raw.objectives.some((item: unknown) => !EXTERNAL_OBJECTIVES.includes(item as ObjectiveKey))) {
            errors.push({ field: `${path}.objectives`, message: 'Objectives must be supported objective keys' });
        }
    }

    const scaling = raw.scaling;
    if (scaling !== undefined) {
        if (!scaling || typeof scaling !== 'object' || Array.isArray(scaling)) {
            errors.push({ field: `${path}.scaling`, message: 'Scaling must be an object' });
        } else {
            const scalingExtra = unknownKeys(scaling, SCALING_KEYS);
            if (scalingExtra.length) errors.push({ field: `${path}.scaling`, message: `Unrecognized scaling field(s): ${scalingExtra.join(', ')}` });
            if (scaling.reducible !== undefined && typeof scaling.reducible !== 'boolean') {
                errors.push({ field: `${path}.scaling.reducible`, message: 'reducible must be a boolean' });
            }
            for (const key of ['reducedDurationMin', 'minimumUsefulDurationMin']) {
                if (scaling[key] !== undefined && !isPositiveInt(scaling[key], 1, 360)) {
                    errors.push({ field: `${path}.scaling.${key}`, message: `${key} must be a whole number 1-360` });
                }
            }
            for (const key of ['reducedSummary', 'fallback']) {
                if (scaling[key] !== undefined && typeof scaling[key] !== 'string') {
                    errors.push({ field: `${path}.scaling.${key}`, message: `${key} must be a string` });
                }
            }
            // An irreducible session's reduction fields are never consulted
            // (D-IRREDUCIBLE); carrying them invites an author to believe otherwise.
            if (scaling.reducible === false && (scaling.reducedSummary !== undefined || scaling.reducedDurationMin !== undefined)) {
                errors.push({ field: `${path}.scaling`, message: 'An irreducible session must not declare a reduced form' });
            }
        }
    }
}

function validateExternalSession(raw: any, index: number, weekCount: number, errors: ValidationError[]): void {
    const path = `sessions[${index}]`;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        errors.push({ field: path, message: 'Session must be an object' });
        return;
    }
    const extra = unknownKeys(raw, SESSION_KEYS);
    if (extra.length) errors.push({ field: path, message: `Unrecognized session field(s): ${extra.join(', ')}` });
    validateExternalSessionEnvelope(raw, index, weekCount, errors);

    const prescription = raw.prescription;
    if (!prescription || typeof prescription !== 'object' || Array.isArray(prescription)) {
        errors.push({ field: `${path}.prescription`, message: 'Prescription is required' });
    } else {
        if (typeof prescription.summary !== 'string' || !prescription.summary) {
            errors.push({ field: `${path}.prescription.summary`, message: 'Prescription summary is required' });
        }
        if (prescription.steps !== undefined) {
            if (!Array.isArray(prescription.steps)) {
                errors.push({ field: `${path}.prescription.steps`, message: 'Steps must be a list' });
            } else {
                prescription.steps.forEach((step: unknown, stepIndex: number) =>
                    validateExternalStep(step, `${path}.prescription.steps[${stepIndex}]`, errors));
            }
        }
    }
}

/**
 * Plan-level fields common to every schema version -- everything except `schema` itself
 * (each version checks its own literal) and how a session's content field is validated
 * (each version passes its own `validateSession` for that). Exported for
 * `sessions/externalPlanV2.ts`'s v2 validator to reuse (M3.6).
 */
export function validateExternalPlanEnvelope(
    raw: any,
    errors: ValidationError[],
    validateSession: (session: unknown, index: number, weekCount: number, errors: ValidationError[]) => void,
): void {
    const extra = unknownKeys(raw, PLAN_KEYS);
    if (extra.length) errors.push({ field: 'plan', message: `Unrecognized field(s): ${extra.join(', ')}` });

    if (typeof raw.planId !== 'string' || !/^[a-z0-9-]{1,64}$/.test(raw.planId)) {
        errors.push({ field: 'planId', message: 'planId must be a lowercase slug of 1-64 characters' });
    }
    if (!isPositiveInt(raw.revision, 1, 10000)) errors.push({ field: 'revision', message: 'revision must be a whole number >= 1' });
    if (typeof raw.title !== 'string' || !raw.title) errors.push({ field: 'title', message: 'title is required' });
    if (!isValidDate(raw.startDate)) errors.push({ field: 'startDate', message: 'startDate must be YYYY-MM-DD' });
    else if (!isMonday(raw.startDate)) errors.push({ field: 'startDate', message: 'startDate must be a Monday' });
    if (!isPositiveInt(raw.weekCount, 1, EXTERNAL_PLAN_MAX_WEEKS)) {
        errors.push({ field: 'weekCount', message: `weekCount must be 1-${EXTERNAL_PLAN_MAX_WEEKS}` });
    }
    if (raw.notes !== undefined && typeof raw.notes !== 'string') errors.push({ field: 'notes', message: 'notes must be a string' });

    if (!Array.isArray(raw.sessions) || raw.sessions.length === 0) {
        errors.push({ field: 'sessions', message: 'At least one session is required' });
    } else if (raw.sessions.length > EXTERNAL_PLAN_MAX_SESSIONS) {
        errors.push({ field: 'sessions', message: `At most ${EXTERNAL_PLAN_MAX_SESSIONS} sessions are supported` });
    } else {
        const weekCount = isPositiveInt(raw.weekCount, 1, EXTERNAL_PLAN_MAX_WEEKS) ? raw.weekCount : EXTERNAL_PLAN_MAX_WEEKS;
        raw.sessions.forEach((session: unknown, index: number) => validateSession(session, index, weekCount, errors));
        const ids = raw.sessions.map((session: any) => session?.id).filter((id: unknown) => typeof id === 'string');
        if (new Set(ids).size !== ids.length) errors.push({ field: 'sessions', message: 'Session ids must be unique within the plan' });
    }
}

/** Strict boundary for an imported plan revision. Rejects the whole document rather than
 * storing a partially-understood plan: a silently dropped session is a session the athlete
 * believes was imported. */
export function validateExternalTrainingPlan(raw: any): ValidationResult<ExternalTrainingPlan> {
    const errors: ValidationError[] = [];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return { isValid: false, errors: [{ field: 'plan', message: 'Plan must be an object' }] };
    }
    if (raw.schema !== EXTERNAL_PLAN_SCHEMA) errors.push({ field: 'schema', message: `Schema must be "${EXTERNAL_PLAN_SCHEMA}"` });
    validateExternalPlanEnvelope(raw, errors, validateExternalSession);

    if (errors.length > 0) return { isValid: false, errors };
    return { isValid: true, errors: [], data: raw as ExternalTrainingPlan };
}

const PLACEMENT_STATUSES: ExternalPlacementStatus[] = ['planned', 'completed', 'moved', 'dropped', 'superseded'];

/** A drop/move reason (ledger export Phase 3C): `null` (asked, left blank) or a known code with an
 * optional short note, and only on a `moved` or `dropped` assignment. */
function placementReasonError(reason: unknown, status: unknown): string | null {
    if (status !== 'moved' && status !== 'dropped') return 'A reason is only recorded on a moved or dropped session';
    if (reason === null) return null;
    if (!reason || typeof reason !== 'object' || Array.isArray(reason)) return 'reason must be an object or null';
    const value = reason as Record<string, unknown>;
    if (unknownKeys(value, ['code', 'note']).length) return 'reason has unrecognized field(s)';
    if (!(PLACEMENT_REASON_CODES as readonly unknown[]).includes(value.code)) return 'Unsupported reason code';
    if (value.note !== undefined && (typeof value.note !== 'string' || value.note.trim() === ''
        || value.note.length > PLACEMENT_REASON_NOTE_MAX)) {
        return `note must be non-empty text of at most ${PLACEMENT_REASON_NOTE_MAX} characters`;
    }
    return null;
}

/** Strict boundary for the mutable half of an imported plan. `firestore.rules` can bound
 * the assignment list's size but cannot iterate it, so without this the overlay -- which
 * decides which session the athlete is shown on which day -- would be the one part of the
 * feature validated at no layer at all. */
export function validateExternalPlanPlacement(raw: any): ValidationResult<ExternalPlanPlacement> {
    const errors: ValidationError[] = [];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return { isValid: false, errors: [{ field: 'placement', message: 'Placement must be an object' }] };
    }
    const extra = unknownKeys(raw, ['userId', 'planId', 'revision', 'assignments', 'successors', 'updatedAt']);
    if (extra.length) errors.push({ field: 'placement', message: `Unrecognized field(s): ${extra.join(', ')}` });
    if (typeof raw.userId !== 'string' || !raw.userId) errors.push({ field: 'userId', message: 'User ID is required' });
    if (typeof raw.planId !== 'string' || !/^[a-z0-9-]{1,64}$/.test(raw.planId)) errors.push({ field: 'planId', message: 'planId must be a lowercase slug' });
    if (!isPositiveInt(raw.revision, 1, 10000)) errors.push({ field: 'revision', message: 'revision must be a whole number >= 1' });
    if (typeof raw.updatedAt !== 'string') errors.push({ field: 'updatedAt', message: 'updatedAt is required' });

    if (!Array.isArray(raw.assignments)) {
        errors.push({ field: 'assignments', message: 'assignments must be a list' });
    } else if (raw.assignments.length > EXTERNAL_PLAN_MAX_SESSIONS) {
        errors.push({ field: 'assignments', message: `At most ${EXTERNAL_PLAN_MAX_SESSIONS} assignments are supported` });
    } else {
        const seen = new Set<string>();
        raw.assignments.forEach((assignment: any, index: number) => {
            const path = `assignments[${index}]`;
            if (!assignment || typeof assignment !== 'object' || Array.isArray(assignment)) {
                errors.push({ field: path, message: 'Assignment must be an object' });
                return;
            }
            const assignmentExtra = unknownKeys(assignment, ['sessionId', 'date', 'status', 'reason', 'movedFrom', 'dayOrder']);
            if (assignmentExtra.length) errors.push({ field: path, message: `Unrecognized field(s): ${assignmentExtra.join(', ')}` });
            if (typeof assignment.sessionId !== 'string' || !assignment.sessionId) {
                errors.push({ field: `${path}.sessionId`, message: 'sessionId is required' });
            } else if (seen.has(assignment.sessionId)) {
                errors.push({ field: `${path}.sessionId`, message: 'A session may hold at most one assignment' });
            } else {
                seen.add(assignment.sessionId);
            }
            if (!isValidDate(assignment.date)) errors.push({ field: `${path}.date`, message: 'date must be YYYY-MM-DD' });
            if (!PLACEMENT_STATUSES.includes(assignment.status)) errors.push({ field: `${path}.status`, message: 'Unsupported status' });
            if (assignment.dayOrder !== undefined && !isPositiveInt(assignment.dayOrder, 1, EXTERNAL_PLAN_MAX_SESSIONS)) {
                errors.push({ field: `${path}.dayOrder`, message: `dayOrder must be a whole number from 1 to ${EXTERNAL_PLAN_MAX_SESSIONS}` });
            }
            if (assignment.movedFrom !== undefined) {
                if (assignment.status !== 'moved') errors.push({ field: `${path}.movedFrom`, message: 'movedFrom is only recorded on a moved session' });
                else if (typeof assignment.movedFrom !== 'string' || !isValidDate(assignment.movedFrom)) {
                    errors.push({ field: `${path}.movedFrom`, message: 'movedFrom must be YYYY-MM-DD' });
                }
            }
            if (assignment.reason !== undefined) {
                const reasonError = placementReasonError(assignment.reason, assignment.status);
                if (reasonError) errors.push({ field: `${path}.reason`, message: reasonError });
            }
        });
    }

    if (raw.successors !== undefined) {
        if (!raw.successors || typeof raw.successors !== 'object' || Array.isArray(raw.successors)
            || Object.entries(raw.successors).some(([id, value]) => {
                const successor = value as { revision?: unknown; sessionId?: unknown } | null;
                return !Array.isArray(raw.assignments) || !raw.assignments.some((item: any) => item && item.sessionId === id && item.status === 'superseded')
                    || !successor || !Number.isSafeInteger(successor.revision) || (successor.revision as number) <= raw.revision
                    || typeof successor.sessionId !== 'string' || !successor.sessionId;
            })) errors.push({ field: 'successors', message: 'Invalid placement successors' });
    }

    if (errors.length > 0) return { isValid: false, errors };
    return { isValid: true, errors: [], data: raw as ExternalPlanPlacement };
}

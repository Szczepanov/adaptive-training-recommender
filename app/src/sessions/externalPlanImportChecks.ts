/**
 * Import-time-only checks on the raw pasted JSON of an external plan. Deliberately not part of
 * `validateSessionDefinition` or the stored-plan read path: revisions stored before these checks
 * existed must stay readable.
 */
import type { ValidationError } from '../engine/validation';
import type { SessionDose, SessionEffort, SessionLoad, SessionStep, StepAlternative } from './models';

type Json = Record<string, unknown>;
/** Exactly the keys of `T`: a missing or extra key fails the type check. */
type KeysOf<T> = Record<keyof T, true>;

const STEP_KEYS = {
    id: true, kind: true, title: true, exerciseRef: true, dose: true, load: true, effort: true,
    quality: true, rest: true, tempo: true, laterality: true, compositionPatterns: true,
    degradedComposition: true, optional: true, alternatives: true, notes: true,
    stopConditions: true, resolutionNote: true,
} satisfies KeysOf<SessionStep>;

const ALTERNATIVE_KEYS = {
    id: true, title: true, exerciseRef: true, dose: true, load: true,
    compositionPatterns: true, degradedComposition: true,
} satisfies KeysOf<StepAlternative>;

const EFFORT_KEYS = { kind: true, target: true, rpe: true, rir: true } satisfies KeysOf<SessionEffort>;

const LOAD_KEYS = {
    bodyweight: { kind: true },
    mass: { kind: true, kg: true },
    band: { kind: true, bandColor: true },
    percent_max: { kind: true, percent: true, exerciseId: true },
    percent_one_rm: { kind: true, percent: true, exerciseId: true },
    relative_step: { kind: true, stepId: true, percent: true },
    descriptive: { kind: true, display: true, description: true },
    unloaded: { kind: true },
} satisfies { [K in SessionLoad['kind']]: KeysOf<Extract<SessionLoad, { kind: K }>> };

/** `metres` is part of `DistanceDose`, an accepted alias of `meters`. */
const DOSE_KEYS = {
    repetition: { kind: true, sets: true, reps: true },
    duration: { kind: true, sets: true, seconds: true },
    distance: { kind: true, sets: true, meters: true, metres: true, targetSplitSeconds: true },
    checkoff: { kind: true, rounds: true },
} satisfies { [K in SessionDose['kind']]: KeysOf<Extract<SessionDose, { kind: K }>> };

const PERCENT_LOAD_KINDS = new Set<unknown>(['percent_one_rm', 'percent_max', 'relative_step']);

const EFFORT_RANGES = [
    { key: 'rpe', min: 1, max: 10 },
    { key: 'rir', min: 0, max: 10 },
] as const;

interface StepContext {
    step: Json;
    path: string;
    label: string;
}

function isObject(value: unknown): value is Json {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Object members of an array, each with its original index. */
function objects(value: unknown): Array<[Json, number]> {
    if (!Array.isArray(value)) return [];
    return value.flatMap((item, index): Array<[Json, number]> => (isObject(item) ? [[item, index]] : []));
}

function nameOf(value: Json, index: number): string {
    return typeof value.id === 'string' && value.id.length > 0 ? value.id : `#${index + 1}`;
}

function definitionSteps(definition: unknown, path: string, label: string): StepContext[] {
    if (!isObject(definition)) return [];
    return objects(definition.blocks).flatMap(([block, blockIndex]) =>
        objects(block.steps).map(([step, stepIndex]) => ({
            step,
            path: `${path}.blocks[${blockIndex}].steps[${stepIndex}]`,
            label: `${label}, step ${nameOf(step, stepIndex)}`,
        })));
}

/** Every authored and reduced step of every session. */
function planSteps(raw: unknown): StepContext[] {
    if (!isObject(raw)) return [];
    return objects(raw.sessions).flatMap(([session, index]) => {
        const path = `sessions[${index}]`;
        const label = `Session ${nameOf(session, index)}`;
        const scaling = isObject(session.scaling) ? session.scaling : {};
        return [
            ...definitionSteps(session.definition, `${path}.definition`, label),
            ...definitionSteps(scaling.reducedDefinition, `${path}.scaling.reducedDefinition`, `${label}, reduced form`),
        ];
    });
}

function percentError(load: unknown, path: string, label: string): ValidationError[] {
    if (!isObject(load) || !PERCENT_LOAD_KINDS.has(load.kind)) return [];
    const { percent } = load;
    if (typeof percent === 'number' && Number.isFinite(percent) && percent > 0) return [];
    return [{ field: `${path}.load.percent`, message: `${label}: ${String(load.kind)} load needs a positive number in "percent".` }];
}

/** Percentage loads without a usable `percent`, on steps and their alternatives. */
export function percentLoadErrors(raw: unknown): ValidationError[] {
    return planSteps(raw).flatMap(({ step, path, label }) => [
        ...percentError(step.load, path, label),
        ...objects(step.alternatives).flatMap(([alternative, index]) =>
            percentError(alternative.load, `${path}.alternatives[${index}]`, label)),
    ]);
}

function isWithin(value: unknown, min: number, max: number): value is number {
    return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
}

function isWithinRange(value: unknown, min: number, max: number): boolean {
    if (!isObject(value)) return isWithin(value, min, max);
    return isWithin(value.min, min, max) && isWithin(value.max, min, max) && value.min <= value.max;
}

function stepEffortErrors({ step, path, label }: StepContext): ValidationError[] {
    const { effort } = step;
    if (effort === undefined) return [];
    if (!isObject(effort)) {
        return [{ field: `${path}.effort`, message: `${label}: "effort" must be an object such as {"rpe": 8} or {"rir": 2}.` }];
    }
    return EFFORT_RANGES
        .filter(({ key, min, max }) => effort[key] !== undefined && !isWithinRange(effort[key], min, max))
        .map(({ key, min, max }) => ({
            field: `${path}.effort.${key}`,
            message: `${label}: effort "${key}" must be a number or {min, max} within ${min}–${max}.`,
        }));
}

/** Malformed step effort. The legacy `kind`/`target` shape is deliberately left alone. */
export function effortErrors(raw: unknown): ValidationError[] {
    return planSteps(raw).flatMap(stepEffortErrors);
}

function stepTimingErrors({ step, path, label }: StepContext): ValidationError[] {
    const errors: ValidationError[] = [];
    const { rest, tempo } = step;
    if (rest !== undefined && !isWithinRange(rest, 0, Number.MAX_VALUE)) {
        errors.push({ field: `${path}.rest`, message: `${label}: "rest" must be seconds of at least 0, or {min, max} with min <= max.` });
    }
    if (tempo !== undefined && typeof tempo !== 'string') {
        errors.push({ field: `${path}.tempo`, message: `${label}: "tempo" must be text such as "3-1-1-0".` });
    }
    return errors;
}

/** Step `rest` and `tempo` the runner and reports cannot read. */
export function timingErrors(raw: unknown): ValidationError[] {
    return planSteps(raw).flatMap(stepTimingErrors);
}

function unknownKeys(value: Json, known: object, prefix: string): string[] {
    return Object.keys(value).filter(key => !Object.hasOwn(known, key)).map(key => `${prefix}${key}`);
}

/** Keys of a `kind`-discriminated object. An unknown kind is the validator's job, not a warning. */
function unknownKindKeys(value: unknown, byKind: Record<string, object>, prefix: string): string[] {
    if (!isObject(value) || typeof value.kind !== 'string' || !Object.hasOwn(byKind, value.kind)) return [];
    return unknownKeys(value, byKind[value.kind], prefix);
}

function prescriptionKeys(value: Json, prefix: string): string[] {
    return [
        ...unknownKindKeys(value.load, LOAD_KEYS, `${prefix}load.`),
        ...unknownKindKeys(value.dose, DOSE_KEYS, `${prefix}dose.`),
    ];
}

function stepUnknownKeys(step: Json): string[] {
    return [
        ...unknownKeys(step, STEP_KEYS, ''),
        ...prescriptionKeys(step, ''),
        ...(isObject(step.effort) ? unknownKeys(step.effort, EFFORT_KEYS, 'effort.') : []),
        ...objects(step.alternatives).flatMap(([alternative, index]) => {
            const prefix = `alternatives[${nameOf(alternative, index)}].`;
            return [...unknownKeys(alternative, ALTERNATIVE_KEYS, prefix), ...prescriptionKeys(alternative, prefix)];
        }),
    ];
}

/** Non-blocking notices for fields the app will not act on. */
export function unknownFieldWarnings(raw: unknown): string[] {
    return planSteps(raw).flatMap(({ step, label }) =>
        stepUnknownKeys(step).map(key => `${label}: "${key}" is not a recognised field and will be ignored.`));
}

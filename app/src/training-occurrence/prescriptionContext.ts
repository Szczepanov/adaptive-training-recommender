/**
 * Authored facts about a step that the prescribed target does not carry. The ledger export adds
 * them to its plain lines; the session report text does not use them.
 */
import type { RangeOrNumber, SessionDefinition, SessionStep } from '../sessions/models';
import { stepName } from '../sessions/stepDisplay';

export interface PrescriptionContext {
    /** Replaces the sets dose where sets do not describe it (checkoff, or nothing authored). */
    dose?: string;
    laterality?: string;
    /** Name of the step a relative load refers to. */
    priorStep?: string;
    /** Legacy `{ kind, target }` effort. */
    rir?: RangeOrNumber;
    rpe?: RangeOrNumber;
    /** A stored effort that is not an object, so no value can be read from it. */
    effortUnreadable?: boolean;
}

const LATERALITY: Readonly<Record<string, string>> = { per_side: 'per side', alternating: 'alternating' };

function doseLabel(step: SessionStep): string | undefined {
    if (!step.dose) return 'dose not specified';
    if (step.dose.kind !== 'checkoff') return undefined;
    const { rounds } = step.dose;
    return rounds === undefined ? 'checkoff' : `${rounds} ${rounds === 1 ? 'round' : 'rounds'}`;
}

function contextOf(step: SessionStep, byId: ReadonlyMap<string, SessionStep>): PrescriptionContext {
    const prior = step.load?.kind === 'relative_step' ? byId.get(step.load.stepId) : undefined;
    const { kind, target } = step.effort ?? {};
    const effortUnreadable = step.effort !== undefined && (step.effort === null || typeof step.effort !== 'object');
    return {
        dose: doseLabel(step),
        laterality: step.laterality ? LATERALITY[step.laterality] : undefined,
        priorStep: prior ? stepName(prior) : undefined,
        ...(kind === 'rir' ? { rir: target } : kind === 'rpe' ? { rpe: target } : {}),
        ...(effortUnreadable ? { effortUnreadable } : {}),
    };
}

export function prescriptionContexts(definition: SessionDefinition): ReadonlyMap<string, PrescriptionContext> {
    const steps = definition.blocks.flatMap(block => block.steps);
    const byId = new Map(steps.map(step => [step.id, step]));
    return new Map(steps.map(step => [step.id, contextOf(step, byId)]));
}

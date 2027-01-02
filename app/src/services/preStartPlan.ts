/**
 * A plan that has not reached its first day governs an otherwise ungoverned date only when the
 * athlete's saved moves put one of its sessions exactly there (`firstDayOf`).
 */
import type { DataState } from '../engine/dataState';
import { occupiesDate, resolvePlacement } from '../engine/externalPlacement';
import type { ExternalPlanHeader, ExternalPlanRevisionActivation, FixedActivity } from '../engine/models';
import { annotateDayOrder } from '../planShift/dayOrder';
import type { AnyExternalTrainingPlan as ExternalTrainingPlan } from '../sessions/externalPlanV2';
import type { ActiveExternalPlan } from './activeExternalPlanService';
import { computeContentHash, type ExternalPlanService } from './externalPlanService';
import { firstDayOf, isPreStartDate } from './preStartWindow';

export interface PreStartReads {
    activations: (planId: string) => ReturnType<ExternalPlanService['getActivationState']>;
    revision: (planId: string, revision: number) => ReturnType<ExternalPlanService['getRevisionState']>;
    placement: (planId: string, revision: number) => ReturnType<ExternalPlanService['getPlacementState']>;
}

interface PreStartRequest {
    userId: string;
    date: string;
    fixedActivities: readonly FixedActivity[];
    degradeInvalidPlacement: boolean;
}

type Failure = Extract<DataState<never>, { status: 'INVALID' | 'UNAVAILABLE' }>;

async function candidateFor(latest: ExternalPlanHeader, request: PreStartRequest, reads: PreStartReads):
    Promise<ActiveExternalPlan | Failure | null> {
    const { planId, revision: number } = latest;
    const placement = await reads.placement(planId, number);
    if (placement.status === 'MISSING') return null;
    if (placement.status === 'INVALID') {
        // The opted-in repair surfaces treat it as unknown; it surfaces on the plan's own dates.
        const isRepairable = !placement.issues.some(issue => issue.code === 'owner-mismatch');
        return request.degradeInvalidPlacement && isRepairable ? null : placement;
    }
    if (placement.status === 'UNAVAILABLE') return placement;
    if (placement.data.revision !== number
        || !placement.data.assignments.some(item => item.date === request.date && occupiesDate(item.status))) return null;
    const [revision, activations] = await Promise.all([reads.revision(planId, number), reads.activations(planId)]);
    if (revision.status === 'MISSING') return null;
    if (revision.status !== 'AVAILABLE') return revision;
    if (activations.status !== 'AVAILABLE') return activations.status === 'MISSING' ? null : activations;
    const activation: Partial<ExternalPlanRevisionActivation> = activations.data.find(item => item.revision === number) ?? {};
    const contentHash = activation.contentHash ?? latest.contentHash;
    if (await computeContentHash(revision.data) !== contentHash || contentHash !== latest.contentHash) {
        return { status: 'INVALID', issues: [{ code: 'activation-content-mismatch', documentPath: `users/${request.userId}/external_plans/${planId}/activations/${number}` }] };
    }
    const plan: ExternalTrainingPlan = revision.data;
    return {
        header: { ...latest, title: plan.title, startDate: plan.startDate, weekCount: plan.weekCount,
            importedAt: activation.activatedAt ?? latest.importedAt,
            supersededFrom: activation.effectiveFrom ?? latest.supersededFrom },
        plan,
        placement: placement.data,
        placed: annotateDayOrder(resolvePlacement(plan, placement.data, { fixedActivities: request.fixedActivities }), plan, placement.data),
        fixedActivities: request.fixedActivities,
    };
}

/** Negative when `left` wins a date both hold: the later import, then the plan id. */
const precedence = (left: ExternalPlanHeader, right: ExternalPlanHeader): number =>
    right.importedAt.localeCompare(left.importedAt) || right.planId.localeCompare(left.planId);

/**
 * The most recently imported plan holding the date, or null when none does. A plan that could not
 * be read and would have won is returned as its failure; one that would have lost is ignored.
 */
export async function resolvePreStartPlan(headers: readonly ExternalPlanHeader[], request: PreStartRequest,
    reads: PreStartReads): Promise<ActiveExternalPlan | Failure | null> {
    const holding = headers.filter(header => isPreStartDate(firstDayOf(header), request.date));
    const results = await Promise.all(holding.map(header => candidateFor(header, request, reads)));
    const [found] = results.flatMap(item => item && !('status' in item) ? [item] : [])
        .sort((left, right) => precedence(left.header, right.header));
    const blocking = results.find((item, index): item is Failure => item !== null && 'status' in item
        && (!found || precedence(holding[index], found.header) < 0));
    return blocking ?? found ?? null;
}

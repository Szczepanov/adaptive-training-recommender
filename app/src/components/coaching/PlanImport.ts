import { createCoachWriteContext } from '../../coaching/coachWrite';
import { importPastedPlan, type PastedPlanResult } from '../../coaching/planPublishing';

/** One coach click on "Import this plan": one change record, and no intent-block activation. */
export function importForAthlete(athleteId: string, today: string, plan: { title: string; revision: number },
    effectiveFrom: string, coachUid: string): Promise<PastedPlanResult> {
    const context = createCoachWriteContext(coachUid, 'plan', `Imported plan "${plan.title}" (revision ${plan.revision})`);
    return importPastedPlan(athleteId, today, plan, effectiveFrom, context);
}

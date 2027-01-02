import type { PlacementReason } from '../ledger/models';
import { withPlacementReason } from './placementReason';
import { activeExternalPlanService, type ActiveExternalPlan, type GovernedPlanDay } from '../services/activeExternalPlanService';
import { externalPlanService } from '../services/externalPlanService';
import { firstDayOf, isPreStartDate } from '../services/preStartWindow';
import { movedSessionGuard } from '../planShift/planShiftService';
import { executionEvidence, readExecutions } from '../planShift/shiftEvidence';
import { isSameRevision } from '../planShift/athleteMove';
import { applyConfirmedProposal, proposeReplacement, type ReplacementProposal } from '../engine/externalPlacement';
import type { ExternalPlacementAssignment, ExternalPlanPlacement, FixedActivity } from '../engine/models';

/** An unreadable history hides nothing here: the save itself refuses a started session. */
export async function readStartedKeys(userId: string, today: string, week: readonly GovernedPlanDay[]): Promise<ReadonlySet<string>> {
  const planIds = [...new Set(week.flatMap(day => day.active ? [day.active.plan.planId] : []))];
  if (planIds.length === 0) return new Set();
  try {
    const executions = await readExecutions(userId, today, today);
    return new Set(planIds.flatMap(planId => [...executionEvidence(executions ?? [], planId).keys()].map(id => `${planId}|${id}`)));
  } catch (error) {
    console.warn('Could not read today\'s sessions before offering moves:', error);
    return new Set();
  }
}

/**
 * A plan cannot move a session onto a date another plan or revision governs: the resolver
 * would never show it there. An ungoverned date shortly before its first day is open to it.
 */
export const datesClosedTo = (source: ActiveExternalPlan, week: readonly GovernedPlanDay[]): string[] => week
  .filter(day => !(day.active && isSameRevision(day.active, source))
    && !(day.active === null && isPreStartDate(firstDayOf(source.header), day.date)))
  .map(day => day.date);

export async function savePlanPlacement(
  userId: string, today: string, source: ActiveExternalPlan, assignments: ExternalPlacementAssignment[], isMove: boolean,
): Promise<void> {
  const change = { planId: source.plan.planId, revision: source.plan.revision, assignments };
  // A move must never take a started session away from its date.
  const verify = isMove ? await movedSessionGuard(userId, source, today, assignments) : undefined;
  // An unreadable overlay has no version to compare; resetting it replaces whatever is there.
  if (!source.placementOverlayInvalid) {
    await externalPlanService.savePlacement(userId, change, {}, { expectedUpdatedAt: source.placement?.updatedAt ?? null, verify });
  } else if (verify) {
    await externalPlanService.savePlacement(userId, change, {}, { verify });
  } else {
    await externalPlanService.savePlacement(userId, change);
  }
}

export async function proposeGovernedReplacement(request: {
  userId: string;
  source: ActiveExternalPlan;
  sessionId: string;
  missedDate: string;
  today: string;
  week: readonly GovernedPlanDay[];
  fixedActivities: FixedActivity[];
}): Promise<ReplacementProposal> {
  const { userId, source, sessionId, missedDate, today, week, fixedActivities } = request;
  const proposal = proposeReplacement(source.plan, source.placement, sessionId, missedDate, { fixedActivities }, today);
  if (proposal.outcome !== 'rescheduled' || !proposal.date) return proposal;
  // A move onto a date another plan or revision governs would vanish, so the athlete picks a
  // day instead. Dates shown this week are already resolved; a carry-forward target beyond
  // the week is resolved here before it is offered.
  const target = proposal.date;
  const shownDay = week.find(day => day.date === target);
  const targetState = shownDay ? null : await activeExternalPlanService.getActivePlanState(userId, target);
  if (targetState && targetState.status !== 'AVAILABLE' && targetState.status !== 'MISSING') {
    return {
      sessionId, missedDate, outcome: 'unresolved',
      rationale: `Which plan governs ${target} could not be verified, so this session cannot move there yet.`,
    };
  }
  const governing = shownDay ? shownDay.active : targetState?.status === 'AVAILABLE' ? targetState.data : null;
  const isOpenBeforeStart = !governing && isPreStartDate(firstDayOf(source.header), target);
  if (!isOpenBeforeStart && !(governing && isSameRevision(governing, source))) {
    return {
      sessionId, missedDate, outcome: 'unresolved',
      rationale: governing
        ? `${target} belongs to another imported plan, so this session cannot move there.`
        : `${target} is outside the days this plan can use, so this session cannot move there.`,
    };
  }
  return proposal;
}

/** The engine's proposal logic is unchanged; the reason is stamped on the result (Phase 3C). */
export function confirmedAssignments(
  userId: string, source: ActiveExternalPlan, proposal: ReplacementProposal, reason: PlacementReason | null,
): ExternalPlacementAssignment[] {
  const overlay: ExternalPlanPlacement = source.placement ?? {
    userId,
    planId: source.plan.planId,
    revision: source.plan.revision,
    assignments: [],
    updatedAt: '',
  };
  return withPlacementReason(
    applyConfirmedProposal(overlay, proposal).assignments, proposal.sessionId, reason, proposal.missedDate,
  );
}

export function chosenDateAssignments(
  source: ActiveExternalPlan, sessionId: string, date: string, reason: PlacementReason | null, movedFrom: string,
): ExternalPlacementAssignment[] {
  return [
    ...(source.placement?.assignments ?? []).filter(item => item.sessionId !== sessionId),
    { sessionId, date, status: 'moved', reason, movedFrom },
  ];
}

/** Pure view rules for the coach's plan: dates by week, what may change, and new-plan checks. */
import { copyWeek, sessionDate } from '../../coaching/planDraft';
import type { EditablePlan } from '../../coaching/planPublishing';
import { MAX_PLAN_WEEKS } from '../../planShift/rebasePlan';
import { weekdayOfDate } from '../../planShift/planShift';
import type { ExternalPlanSessionV6, ExternalTrainingPlanV6 } from '../../sessions/externalPlanV6';
import { addDaysToLocalDateString, getDayDiff } from '../../utils/localDate';

export interface PlanDay { date: string; sessions: ExternalPlanSessionV6[] }
export interface PlanWeekDays { week: number; days: PlanDay[] }

export function dayLabel(date: string): string {
    const weekday = weekdayOfDate(date);
    return `${weekday[0].toUpperCase()}${weekday.slice(1, 3)} ${date}`;
}

export function weekDates(startDate: string, week: number): string[] {
    return Array.from({ length: 7 }, (_, day) => addDaysToLocalDateString(startDate, (week - 1) * 7 + day));
}

export function planWeeks(plan: ExternalTrainingPlanV6): PlanWeekDays[] {
    return Array.from({ length: plan.weekCount }, (_, index) => ({
        week: index + 1,
        days: weekDates(plan.startDate, index + 1).map(date => ({
            date, sessions: plan.sessions.filter(session => sessionDate(plan, session) === date),
        })),
    }));
}

/** The first date a session may be added or moved to. */
export const earliestDate = (draft: Pick<EditablePlan, 'plan' | 'effectiveFrom'>): string =>
    draft.effectiveFrom > draft.plan.startDate ? draft.effectiveFrom : draft.plan.startDate;

/** Changeable sessions still dated before the new revision takes effect: it would never show them. */
export const flaggedSessions = (draft: EditablePlan): ExternalPlanSessionV6[] => draft.plan.sessions
    .filter(session => !draft.locked.has(session.id) && sessionDate(draft.plan, session) < draft.effectiveFrom);

export function copyWeekTargets(plan: ExternalTrainingPlanV6, fromWeek: number): number[] {
    const last = Math.min(MAX_PLAN_WEEKS, plan.weekCount + 1);
    return Array.from({ length: last }, (_, index) => index + 1).filter(week => week !== fromWeek);
}

/** Copies a week unless one of the copies would land before the earliest allowed date. */
export function copyWeekFrom(draft: EditablePlan, fromWeek: number, toWeek: number): ExternalTrainingPlanV6 {
    const next = copyWeek(draft.plan, fromWeek, toWeek);
    const existing = new Set(draft.plan.sessions.map(session => session.id));
    const earliest = earliestDate(draft);
    if (next.sessions.some(session => !existing.has(session.id) && sessionDate(next, session) < earliest)) {
        throw new Error(`Sessions cannot be copied to a date before ${earliest}. Choose a later week.`);
    }
    return next;
}

export interface NewPlanValues { title: string; startDate: string; weekCount: number }

export function nextMonday(today: string): string {
    let date = today;
    while (weekdayOfDate(date) !== 'monday') date = addDaysToLocalDateString(date, 1);
    return date;
}

export function newPlanError({ title, startDate, weekCount }: NewPlanValues, today: string): string | null {
    if (!title.trim()) return 'Enter a plan title.';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || weekdayOfDate(startDate) !== 'monday') return 'The start date must be a Monday.';
    if (!Number.isInteger(weekCount) || weekCount < 1 || weekCount > MAX_PLAN_WEEKS) return `Choose 1 to ${MAX_PLAN_WEEKS} weeks.`;
    if (getDayDiff(addDaysToLocalDateString(startDate, weekCount * 7 - 1), today) < 0) return 'This plan would already be over. Choose a later start date.';
    return null;
}

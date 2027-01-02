import { getLocalDateString } from '../../utils/localDate.ts';
import { firstDayOf, isPreStartDate } from '../../services/preStartWindow.ts';
import { parseUtcTimestampMs } from './dEvalCriteria.ts';
import type { DEvalRawPlanRevision } from './dEvalRawLedger.ts';

export type PlanGovernance = (date: string) => DEvalRawPlanRevision | null;

/**
 * Resolves the stored revision that governed a Warsaw date. Mirrors `ActiveExternalPlanService`:
 * within a plan, the latest activation effective by the date whose own horizon covers it; across
 * plans, the most recently imported. A revision imported after the date (or after `asOfMs`, when
 * an instant cutoff is supplied) never governed it, because the criteria use the assignments as
 * they stood at that cutoff. Results are memoized per date.
 *
 * Also mirrors the fallback in `preStartPlan.ts`: when nothing governs a date, a plan whose
 * newest revision starts within the following six days governs it if `isPlacedOn` reports that
 * a saved placement puts a session exactly there.
 */
export function createPlanGovernance(
    revisions: Iterable<DEvalRawPlanRevision>,
    asOfMs: number | null = null,
    isPlacedOn: (revision: DEvalRawPlanRevision, date: string) => boolean = () => false,
): PlanGovernance {
    const dated = [...revisions].flatMap(revision => {
        const importedMs = parseUtcTimestampMs(revision.importedAt);
        if (importedMs === null) return [];
        if (asOfMs !== null && importedMs > asOfMs) return [];
        return [{ revision, importedMs, importedOn: getLocalDateString(new Date(importedMs)) }];
    });
    const cache = new Map<string, DEvalRawPlanRevision | null>();

    const resolve: PlanGovernance = date => {
        const byPlan = new Map<string, { revision: DEvalRawPlanRevision; importedMs: number }>();
        for (const { revision, importedMs, importedOn } of dated) {
            const { effectiveFrom, startDate, endDate } = revision.horizon;
            if (effectiveFrom > date || startDate > date || endDate < date) continue;
            if (importedOn > date) continue;
            const current = byPlan.get(revision.planId)?.revision;
            if (
                !current
                || effectiveFrom > current.horizon.effectiveFrom
                || (effectiveFrom === current.horizon.effectiveFrom && revision.revision > current.revision)
            ) {
                byPlan.set(revision.planId, { revision, importedMs });
            }
        }
        return mostRecent([...byPlan.values()]) ?? resolvePreStart(date);
    };

    const mostRecent = (items: { revision: DEvalRawPlanRevision; importedMs: number }[]) => items.sort((a, b) =>
        b.importedMs - a.importedMs || b.revision.planId.localeCompare(a.revision.planId))[0]?.revision ?? null;

    const resolvePreStart = (date: string): DEvalRawPlanRevision | null => {
        const newest = new Map<string, { revision: DEvalRawPlanRevision; importedMs: number }>();
        for (const { revision, importedMs, importedOn } of dated) {
            if (importedOn > date) continue;
            if (revision.revision > (newest.get(revision.planId)?.revision.revision ?? 0)) {
                newest.set(revision.planId, { revision, importedMs });
            }
        }
        return mostRecent([...newest.values()].filter(({ revision }) => {
            const { startDate, effectiveFrom } = revision.horizon;
            return isPreStartDate(firstDayOf({ startDate, supersededFrom: effectiveFrom }), date) && isPlacedOn(revision, date);
        }));
    };

    return date => {
        const cached = cache.get(date);
        if (cached !== undefined) return cached;
        const governing = resolve(date);
        cache.set(date, governing);
        return governing;
    };
}

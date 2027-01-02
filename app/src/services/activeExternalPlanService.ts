import { MAX_DAYS_PAST_PLAN } from '../planShift/planShift';
import { addDaysToLocalDateString } from '../utils/localDate';
import type { DataState } from '../engine/dataState';
import { occupiesDate, resolvePlacement, resolveRestDatesByDate, type PlacedSession } from '../engine/externalPlacement';
import type {
    ExternalPlanHeader,
    ExternalPlanPlacement,
    ExternalPlanRevisionActivation,
    FixedActivity,
    ScheduleWindow,
} from '../engine/models';
import type { ExternalPlanContext, ExternalRestContext } from '../engine/rules';
import { estimateAuthoredSessionSystemicCost } from '../engine/authoredSessionGates';
import type { DailyLedgerResult } from '../engine/dailyLedger';
import { proposeBundlePlacement, type BundlePlacementProposal, type IntradayBundleMember, type ResolvedWindowBinding } from '../engine/intradayBundlePlacement';
import { externalPlanService, type ExternalPlanService } from './externalPlanService';
import { annotateDayOrder, sortDaySessions } from '../planShift/dayOrder';
import { resolvePreStartPlan } from './preStartPlan';
import { computeContentHash } from './externalPlanService';
// M3.6: an active plan may be any supported schema version -- resolvePlacement and most
// downstream session handling read envelope fields shared by every version. ADR-0035 adds
// plan-level rest directives in v3, resolved separately below rather than faked as sessions.
import type { AnyExternalTrainingPlan as ExternalTrainingPlan, AnyExternalPlanSession as ExternalPlanSession } from '../sessions/externalPlanV2';
import type { ExternalIntradayPlacement, ExternalPlanSessionV4 } from '../sessions/externalPlanV4';
import { isExternalPlanOccurrence, type SessionOccurrence } from '../sessions/models';

export interface ActiveExternalPlan {
    header: ExternalPlanHeader;
    plan: ExternalTrainingPlan;
    /** Null when the athlete has never rescheduled anything in this revision. */
    placement: ExternalPlanPlacement | null;
    /** Every session resolved to a date, overlay applied. */
    placed: readonly PlacedSession[];
    /** The occupancy `placed` was resolved with: resolving new dates without it can show other ones. */
    fixedActivities?: readonly FixedActivity[];
    /**
     * #1172: set only for callers that opt in with `degradeInvalidPlacement`. The stored
     * overlay is unreadable, so `placement` is null and `placed` uses the plan's own dates.
     * That is an unknown placement, never "no moves".
     */
    placementOverlayInvalid?: true;
}

export interface ActivePlanReadOptions {
    /** Ledger capture cannot interpret a corrupt header as a confirmed empty calendar. */
    failOnInvalidHeader?: boolean;
    /**
     * Resolve a valid plan whose placement overlay alone is INVALID at its default dates,
     * flagged with `placementOverlayInvalid`, instead of failing the whole plan. Only the
     * placement-repair surfaces opt in; engine-facing callers keep the fail-closed default.
     */
    degradeInvalidPlacement?: boolean;
}

type ActivePlanReadCache = {
    ids?: ReturnType<ExternalPlanService['listPlanIds']>;
    headers: Map<string, ReturnType<ExternalPlanService['getHeaderState']>>;
    activations: Map<string, ReturnType<ExternalPlanService['getActivationState']>>;
    revisions: Map<string, ReturnType<ExternalPlanService['getRevisionState']>>;
    placements: Map<string, ReturnType<ExternalPlanService['getPlacementState']>>;
};

/** Last date the plan covers, inclusive. */
export function planEndDate(header: Pick<ExternalPlanHeader, 'startDate' | 'weekCount'>): string {
    return addDaysToLocalDateString(header.startDate, header.weekCount * 7 - 1);
}

const PRIORITY_RANK = { key: 3, supporting: 2, optional: 1 } as const;

/** All sessions still to be done on a date. Completed/dropped/superseded sessions no
 * longer participate in today's decision. This is a placement/query API; it does not by
 * itself turn the singular external-session adjudicator into a multi-session executor. */
export function placedSessionsForDate(active: ActiveExternalPlan, date: string): PlacedSession[] {
    return active.placed.filter(item =>
        item.date === date && (item.status === 'planned' || item.status === 'moved'),
    );
}

/**
 * Read-only plural projection of every placed session on a date. This is useful to callers
 * that need to inspect/render the full authored day. The live recommendation engine still
 * accepts one `ExternalPlanContext`; callers must not interpret this helper as evidence
 * that secondary same-day sessions have been independently adjudicated or made executable.
 */
export function externalPlanContextsForDate(active: ActiveExternalPlan, date: string): ExternalPlanContext[] {
    return placedSessionsForDate(active, date).map(placed => ({
        planId: active.plan.planId,
        revision: active.plan.revision,
        session: placed.session,
        contentHash: active.header.contentHash,
    }));
}

function hasIntraday(session: ExternalPlanSession): session is ExternalPlanSessionV4 & { intraday: ExternalIntradayPlacement } {
    return 'intraday' in session && session.intraday !== undefined;
}

/**
 * ADR-0036 (H4) D-PLACEMENT: inputs a bundle-aware caller must already have to hand --
 * the athlete's real same-date availability windows, the fixed activities that could
 * occupy part of the date, and the day's already-resolved shared minute/systemic-cost
 * ledger. This module never estimates dose/duration/cost itself; it reuses the same
 * `estimateAuthoredSessionSystemicCost`/`SessionDefinition.duration` authorities the
 * manually-authored additional-session path already uses (ADR: "keep the current common
 * cost/eligibility authorities").
 */
export interface IntradayBundlePlacementContext {
    scheduleWindows: readonly ScheduleWindow[];
    fixedActivities: readonly FixedActivity[];
    ledger: DailyLedgerResult;
    /**
     * H4 (#434) PR 3, Phase 2 step 7: real per-member execution state, keyed by the v4
     * session's own `sessionId` (`ExternalPlanSessionV4.id`), when the caller has already
     * resolved today's occurrence/launch state for this bundle. Absent (or a member with
     * no entry) falls back to `started: false` -- the exact pre-PR-3 behavior -- so a
     * caller that has not yet wired occurrence lookups keeps working unchanged.
     */
    memberState?: ReadonlyMap<string, { started: boolean; existingBinding?: ResolvedWindowBinding }>;
}

export interface IntradayBundlePlanSessionProjection {
    sessionId: string;
    date: string;
    status: 'planned' | 'moved';
}

/**
 * H4 (#434) PR 3 step 7: maps today's already-fetched external-plan occurrences onto
 * `IntradayBundlePlacementContext['memberState']`, keyed by the v4 session's own
 * `sessionId` via `externalPlanRef.sessionId`. Pure and unit-testable on its own --
 * `Home.tsx` only needs to fetch the occurrences (`sessionOccurrenceService
 * .getExternalPlanOccurrencesForDate`) and pass the result through.
 *
 * `activePlanRef` is required, not optional: `getExternalPlanOccurrencesForDate` returns
 * every external-plan occurrence for the date regardless of which plan or revision it
 * belongs to, and a v4 session's `sessionId` is plan-internal, not globally unique -- a
 * stale occurrence from a superseded revision, or an unrelated imported plan that happens
 * to reuse the same session id, could otherwise silently apply its `started`/
 * `existingBinding` to the *current* plan's member of the same id. Only an occurrence
 * whose `externalPlanRef` matches the active plan's `planId` **and** `revision` is
 * considered; every other occurrence is skipped, not merged.
 *
 * `started` is true once the occurrence's execution has actually begun --
 * `active`/`completed`/`abandoned` -- never for `scheduled` (not launched),
 * `missed` (never launched), or `superseded`/`skipped` (already excluded by
 * `getExternalPlanOccurrencesForDate`, but excluded here too for callers that pass an
 * unfiltered list). `existingBinding` is populated only for a started member that also
 * carries a persisted `windowBinding` -- until a caller passes `windowBinding` into
 * `getOrCreateExternalPlanOccurrence` when creating a bundle member's occurrence, this
 * stays absent even for a started member; `started` alone is still real and meaningful.
 */
export function buildIntradayMemberState(
    occurrences: readonly SessionOccurrence[],
    activePlanRef: { planId: string; revision: number },
): NonNullable<IntradayBundlePlacementContext['memberState']> {
    const memberState = new Map<string, { started: boolean; existingBinding?: ResolvedWindowBinding }>();
    for (const occurrence of occurrences) {
        if (!isExternalPlanOccurrence(occurrence)) continue;
        if (occurrence.externalPlanRef.planId !== activePlanRef.planId
            || occurrence.externalPlanRef.revision !== activePlanRef.revision) continue;
        const started = occurrence.state === 'active' || occurrence.state === 'completed' || occurrence.state === 'abandoned';
        const windowBinding = occurrence.windowBinding;
        const sessionId = occurrence.externalPlanRef.sessionId;
        memberState.set(sessionId, {
            started,
            ...(started && windowBinding ? {
                existingBinding: {
                    sessionId,
                    windowId: windowBinding.windowId,
                    boundStartLocal: windowBinding.boundStartLocal,
                    boundEndLocal: windowBinding.boundEndLocal,
                    startInstant: windowBinding.startInstant,
                    endInstant: windowBinding.endInstant,
                },
            } : {}),
        });
    }
    return memberState;
}

function toMembers(
    bundleSessions: readonly (PlacedSession & { session: ExternalPlanSessionV4 & { intraday: ExternalIntradayPlacement } })[],
    memberState?: IntradayBundlePlacementContext['memberState'],
): IntradayBundleMember[] {
    return bundleSessions.map(placed => {
        const { intraday, definition, priority, id, gating } = placed.session;
        // ADR-0036 D-WINDOW: plan gating never creates athlete availability or broadens
        // a window's context. Project the session's existing feasibility requirements
        // into the pure placement member so D-PLACEMENT can intersect them with the
        // selected window's equipment/environment restrictions.
        const requiredContext = {
            ...(gating.equipment !== undefined ? { requiredEquipment: gating.equipment } : {}),
            ...(gating.environment !== undefined ? { requiredEnvironment: gating.environment } : {}),
        };
        // ADR-0036 D-PLACEMENT: "once a member starts, do not move its history." Before
        // PR 3 wired real occurrence state through, every member was evaluated as
        // not-yet-started regardless of what actually happened -- a placed-but-launched
        // member's window could be silently reassigned on the next dashboard load. The
        // caller-supplied state is authoritative when present.
        const state = memberState?.get(id);
        return {
            sessionId: id,
            order: intraday.order,
            priority,
            requestedWindow: intraday.window,
            ...requiredContext,
            afterSessionId: intraday.afterSessionId,
            minimumSeparationMinutes: intraday.minimumSeparationMinutes,
            estimatedMinutes: definition.duration?.max ?? definition.duration?.min ?? 45,
            estimatedSystemicCost: estimateAuthoredSessionSystemicCost(definition),
            started: state?.started ?? false,
            ...(state?.existingBinding !== undefined ? { existingBinding: state.existingBinding } : {}),
        };
    });
}

/**
 * D-PLACEMENT: resolves the real window/order/rest/budget placement for one date's v4
 * intraday bundle, or `null` when no session placed on that date carries `intraday`.
 *
 * `bundleId` is only unique within a plan week (D-SCHEMA scopes it per `(week, bundleId)`,
 * not per resolved date), and an athlete's explicit per-session overlay can move any
 * single session -- including one bundle member independently of its siblings -- to an
 * arbitrary date. So two different bundle instances (different weeks, coincidentally
 * reusing the same descriptive `bundleId`, or one bundle's stray member relocated onto
 * another bundle's date) can both have intraday-bearing sessions placed on the same date.
 * This groups by `(week, bundleId)` first rather than assuming every intraday-bearing
 * session on the date belongs to one bundle. If more than one group resolves, the first
 * to place feasibly wins (groups ordered deterministically by key); if none place, the
 * first group's infeasible result is reported, so the outcome never depends on object/
 * array iteration order.
 */
export function resolveIntradayBundlePlacement(
    active: ActiveExternalPlan,
    date: string,
    context: IntradayBundlePlacementContext,
): BundlePlacementProposal | null {
    const bundleSessions = placedSessionsForDate(active, date)
        .filter((placed): placed is PlacedSession & { session: ExternalPlanSessionV4 & { intraday: ExternalIntradayPlacement } } => hasIntraday(placed.session));
    if (bundleSessions.length === 0) return null;

    const groups = new Map<string, (PlacedSession & { session: ExternalPlanSessionV4 & { intraday: ExternalIntradayPlacement } })[]>();
    for (const placed of bundleSessions) {
        const key = `${placed.session.placement.week}:${placed.session.intraday.bundleId}`;
        const group = groups.get(key) ?? [];
        group.push(placed);
        groups.set(key, group);
    }

    const restDates = new Set(resolveRestDatesByDate(active.plan).keys());
    let firstResult: BundlePlacementProposal | null = null;
    for (const key of [...groups.keys()].sort()) {
        const groupSessions = groups.get(key)!;
        const bundleId = groupSessions[0].session.intraday.bundleId;
        const result = proposeBundlePlacement(bundleId, date, toMembers(groupSessions, context.memberState), context.scheduleWindows, context.fixedActivities, restDates, context.ledger);
        firstResult ??= result;
        if (result.outcome === 'placed') return result;
    }
    return firstResult;
}

/** Frozen projection used by D-AUDIT; it deliberately performs no live lookup. */
export function intradayBundlePlacementReplayInputs(
    active: ActiveExternalPlan,
    date: string,
    context: IntradayBundlePlacementContext,
    bundleId: string,
): { members: IntradayBundleMember[]; restDates: string[]; planSessions: IntradayBundlePlanSessionProjection[] } | null {
    const sessions = placedSessionsForDate(active, date)
        .filter((placed): placed is PlacedSession & { session: ExternalPlanSessionV4 & { intraday: ExternalIntradayPlacement } } => hasIntraday(placed.session))
        .filter(placed => placed.session.intraday.bundleId === bundleId);
    return sessions.length === 0 ? null : {
        members: toMembers(sessions, context.memberState),
        restDates: [...resolveRestDatesByDate(active.plan).keys()].sort(),
        planSessions: sessions.map(placed => ({
            sessionId: placed.session.id,
            date: placed.date,
            status: placed.status === 'moved' ? 'moved' : 'planned',
        })),
    };
}

/**
 * Primary session for today's singular external adjudication path. On an intentional
 * double/triple day choose the plan author's strongest priority, then session id for a
 * deterministic tie-break rather than depending on array/input order.
 *
 * When `bundleContext` is supplied and this date's sessions include a v4 intraday bundle
 * that resolves feasibly (D-PLACEMENT), the bundle's own earliest-`order` member is the
 * authored day's primary intent -- real window/rest/budget feasibility is now proven,
 * not just priority-guessed. An infeasible or absent bundle falls back to the exact
 * priority-rank tie-break this function already used before D-PLACEMENT existed.
 */
export function placedSessionForDate(
    active: ActiveExternalPlan,
    date: string,
    bundleContext?: IntradayBundlePlacementContext,
): PlacedSession | null {
    const sessions = placedSessionsForDate(active, date);
    if (sessions.length === 0) return null;

    if (bundleContext) {
        const bundlePlacement = resolveIntradayBundlePlacement(active, date, bundleContext);
        // `bindings` is already ordered by ascending `order` (proposeBundlePlacement maps
        // over its sorted member list), so its first entry is the winning bundle's own
        // earliest-order member -- derived from the one bundle instance that actually
        // resolved, never re-derived by scanning every intraday-bearing session on the
        // date (which could span more than one bundle instance; see
        // `resolveIntradayBundlePlacement`'s doc comment).
        const primaryId = bundlePlacement?.outcome === 'placed' ? bundlePlacement.bindings?.[0]?.sessionId : undefined;
        const primary = primaryId ? sessions.find(placed => placed.session.id === primaryId) : undefined;
        if (primary) return primary;
    }

    if (sessions.length === 1) return sessions[0];
    return [...sessions].sort((left, right) =>
        PRIORITY_RANK[right.session.priority] - PRIORITY_RANK[left.session.priority]
        || left.session.id.localeCompare(right.session.id),
    )[0];
}

/**
 * Builds the primary adjudication input for one day, or null when nothing is placed. The
 * `contentHash` comes from the stored header rather than being recomputed here, so the
 * decision audit records the hash the import actually agreed to (ADR-0019 D-IMMUT).
 *
 * `bundleContext`, when supplied, activates D-PLACEMENT: the primary session is chosen
 * bundle-order-aware rather than purely by priority (see `placedSessionForDate`).
 * Launching this session still goes through the single-session path unchanged; a
 * non-primary bundle member's own launch goes through issue #434's separate
 * execution-binding pipeline (`intradayBundleMemberAdjudication.ts` /
 * `intradayLaunchClaim.ts`), not through this function.
 *
 * This function does not itself persist the resolved bundle placement for display --
 * `resolveIntradayBundlePlacement`'s result is recorded by the caller (`Home.tsx`, via
 * `intradayBundlePlacementAuditService.ts`) into a separate sibling document, because
 * `hasValidRecommendationAudit`'s `externalPlan` shape is already at Firestore's
 * per-request rule-evaluation ceiling with no room left for it (verified with the
 * emulator suite); see the comment there.
 */
export function externalPlanContextForDate(
    active: ActiveExternalPlan,
    date: string,
    bundleContext?: IntradayBundlePlacementContext,
): ExternalPlanContext | null {
    const placed = placedSessionForDate(active, date, bundleContext);
    if (!placed) return null;
    return {
        planId: active.plan.planId,
        revision: active.plan.revision,
        session: placed.session,
        contentHash: active.header.contentHash,
    };
}

/**
 * ADR-0035: builds the authored-rest adjudication input for one day. A live placed session
 * wins over the rest directive because the only supported way they can coexist is an
 * already-confirmed overlay assignment onto a protected date; import rejects fixed-session
 * / rest contradictions before storage. This keeps the production resolver's observable
 * states singular: session, rest, or unplanned -- never both session and rest.
 */
export function externalRestContextForDate(active: ActiveExternalPlan, date: string): ExternalRestContext | null {
    if (placedSessionForDate(active, date)) return null;
    const directive = resolveRestDatesByDate(active.plan).get(date);
    if (!directive) return null;
    return {
        planId: active.plan.planId,
        revision: active.plan.revision,
        directive,
        date,
        contentHash: active.header.contentHash,
    };
}

/** One date of a display window and the plan that governs it, or null when none does. */
export interface GovernedPlanDay {
    date: string;
    active: ActiveExternalPlan | null;
}

/**
 * Pairs consecutive dates from `startDate` with their per-date resolver states. A window is
 * never shown as one plan: once a newly imported plan's horizon begins, its dates belong to
 * it even while today still belongs to the outgoing plan. Fails closed on the first
 * INVALID/UNAVAILABLE date, as a single-date read does.
 */
export function governedPlanDays(
    startDate: string,
    states: readonly DataState<ActiveExternalPlan>[],
): DataState<GovernedPlanDay[]> {
    const failed = states.find(state => state.status === 'INVALID' || state.status === 'UNAVAILABLE');
    if (failed) return failed;
    return {
        status: 'AVAILABLE',
        data: states.map((state, offset) => ({
            date: addDaysToLocalDateString(startDate, offset),
            active: state.status === 'AVAILABLE' ? state.data : null,
        })),
        revision: null,
    };
}

/** Every placed session (any status) on each day, taken only from that day's governing plan, in day order. */
export function governedPlacedSessions(days: readonly GovernedPlanDay[]): PlacedSession[] {
    return days.flatMap(day => sortDaySessions(day.active?.placed.filter(item => item.date === day.date) ?? []));
}

/** Authored rest days (ADR-0035) in the window, each read from the plan governing that date. */
export function governedRestDates(days: readonly GovernedPlanDay[]): string[] {
    return days
        .filter(day => day.active !== null && resolveRestDatesByDate(day.active.plan).has(day.date))
        .map(day => day.date);
}

/** Titles of the plans governing the window, in date order, one per plan. */
export function governingPlanTitles(days: readonly GovernedPlanDay[]): string[] {
    const seen = new Set<string>();
    const titles: string[] = [];
    for (const day of days) {
        if (!day.active || seen.has(day.active.plan.planId)) continue;
        seen.add(day.active.plan.planId);
        titles.push(day.active.plan.title);
    }
    return titles;
}

/**
 * Resolves which imported plan governs a given date.
 *
 * There is deliberately no stored "active plan" pointer. A plan already declares the dates
 * it covers, so a pointer would be a second source of truth that can disagree with them —
 * and the disagreement would surface as a session silently vanishing from the athlete's
 * day. When two plans overlap a date the most recently imported one wins, which is the
 * only ordering an athlete who just pasted a new block would expect.
 *
 * `supersededFrom` is also an effective-from boundary, not documentation: a newly imported
 * revision must never be used to recompute a date before the athlete said it takes effect.
 * The one exception is a fallback (`preStartPlan.ts`): a session the athlete moved into the
 * days before a plan's first day is shown there when no plan otherwise governs that date.
 *
 * Immutable activation history is date-aware: among effective activations, the resolver uses
 * the newest revision whose own plan horizon covers the requested date, so a successor that
 * starts later cannot erase the still-covering predecessor before its own horizon begins.
 */
export class ActiveExternalPlanService {
    private readonly plans: ExternalPlanService;

    constructor(plans: ExternalPlanService = externalPlanService) {
        this.plans = plans;
    }

    async getActivePlanState(
        userId: string,
        date: string,
        fixedActivities: readonly FixedActivity[] = [],
        options: ActivePlanReadOptions = {},
    ): Promise<DataState<ActiveExternalPlan>> {
        return this.resolveActivePlanState(userId, date, fixedActivities, options);
    }

    /** Resolves a contiguous date range while reusing immutable plan reads within this request. */
    async getActivePlanStatesInRange(
        userId: string,
        startDate: string,
        endDate: string,
        fixedActivities: readonly FixedActivity[] = [],
        options: ActivePlanReadOptions = {},
    ): Promise<DataState<ActiveExternalPlan>[]> {
        const cache: ActivePlanReadCache = { headers: new Map(), activations: new Map(), revisions: new Map(), placements: new Map() };
        const dates: string[] = [];
        for (let date = startDate; date <= endDate; date = addDaysToLocalDateString(date, 1)) dates.push(date);
        return Promise.all(dates.map(date => this.resolveActivePlanState(userId, date, fixedActivities, options, cache)));
    }

    /** `dayCount` consecutive dates from `startDate`, each with the plan that governs it. */
    async getGovernedPlanDays(
        userId: string,
        startDate: string,
        dayCount: number,
        fixedActivities: readonly FixedActivity[] = [],
        options: ActivePlanReadOptions = {},
    ): Promise<DataState<GovernedPlanDay[]>> {
        const endDate = addDaysToLocalDateString(startDate, dayCount - 1);
        const states = await this.getActivePlanStatesInRange(userId, startDate, endDate, fixedActivities, options);
        return governedPlanDays(startDate, states);
    }

    private async resolveActivePlanState(
        userId: string,
        date: string,
        fixedActivities: readonly FixedActivity[],
        options: ActivePlanReadOptions,
        cache?: ActivePlanReadCache,
    ): Promise<DataState<ActiveExternalPlan>> {
        const read = <T>(map: Map<string, Promise<T>>, key: string, load: () => Promise<T>): Promise<T> => {
            let pending = map.get(key);
            if (!pending) { pending = load(); map.set(key, pending); }
            return pending;
        };
        const idsPending = cache ? (cache.ids ??= this.plans.listPlanIds(userId)) : this.plans.listPlanIds(userId);
        const ids = await idsPending;
        if (ids.status !== 'AVAILABLE') return ids;
        if (ids.data.length === 0) return { status: 'MISSING' };

        const headerStates = await Promise.all(ids.data.map(planId => cache
            ? read(cache.headers, planId, () => this.plans.getHeaderState(userId, planId))
            : this.plans.getHeaderState(userId, planId)));
        const unavailable = headerStates.find(state => state.status === 'UNAVAILABLE');
        if (unavailable) return unavailable;
        const invalid = headerStates.find(state => state.status === 'INVALID');
        if (invalid && options.failOnInvalidHeader) return invalid;

        const candidates: ActiveExternalPlan[] = [];
        for (const headerState of headerStates) {
            if (headerState.status !== 'AVAILABLE') continue;
            const latestHeader = headerState.data;
            const activationState = await (cache
                ? read(cache.activations, latestHeader.planId, () => this.plans.getActivationState(userId, latestHeader.planId))
                : this.plans.getActivationState(userId, latestHeader.planId));
            if (activationState.status !== 'AVAILABLE') return activationState;
            const activations = activationState.data.length > 0
                ? activationState.data
                : [{
                    userId, planId: latestHeader.planId, revision: latestHeader.revision,
                    contentHash: latestHeader.contentHash,
                    effectiveFrom: latestHeader.supersededFrom ?? latestHeader.startDate,
                    activatedAt: latestHeader.importedAt,
                } satisfies ExternalPlanRevisionActivation];
            const applicableActivations = [...activations]
                .filter(item => item.effectiveFrom <= date)
                .sort((left, right) => right.effectiveFrom.localeCompare(left.effectiveFrom) || right.revision - left.revision);
            for (const activation of applicableActivations) {
                const revisionKey = `${latestHeader.planId}:${activation.revision}`;
                const revision = await (cache
                    ? read(cache.revisions, revisionKey, () => this.plans.getRevisionState(userId, latestHeader.planId, activation.revision))
                    : this.plans.getRevisionState(userId, latestHeader.planId, activation.revision));
                if (revision.status === 'MISSING') {
                    return {
                        status: 'INVALID',
                        issues: [{
                            code: 'activation-revision-missing',
                            documentPath: `users/${userId}/external_plans/${latestHeader.planId}/revisions/${activation.revision}`,
                        }],
                    };
                }
                if (revision.status !== 'AVAILABLE') return revision;
                const planHash = await computeContentHash(revision.data);
                if (planHash !== activation.contentHash
                    || (activation.revision === latestHeader.revision && latestHeader.contentHash !== activation.contentHash)) {
                    return { status: 'INVALID', issues: [{ code: 'activation-content-mismatch', documentPath: `users/${userId}/external_plans/${latestHeader.planId}/activations/${activation.revision}` }] };
                }
                const endDate = planEndDate(revision.data);
                const isPastEnd = date > endDate;
                // ADR-0055: a shifted plan may finish late. Its overlay is read only inside that window.
                // A replaced revision never comes back that way: only the newest one can finish late.
                if (revision.data.startDate > date || date > addDaysToLocalDateString(endDate, MAX_DAYS_PAST_PLAN)) continue;
                if (isPastEnd && activation !== applicableActivations[0]) continue;

                const placementState = await (cache
                    ? read(cache.placements, revisionKey, () => this.plans.getPlacementState(userId, latestHeader.planId, activation.revision))
                    : this.plans.getPlacementState(userId, latestHeader.planId, activation.revision));
                if (isPastEnd && placementState.status !== 'UNAVAILABLE' && !(placementState.status === 'AVAILABLE'
                    && placementState.data.assignments.some(item => item.date >= date && occupiesDate(item.status)))) continue;
                // An unreadable or malformed overlay is unknown, never a clean placement. An opted-in
                // caller gets the default dates with an explicit flag instead of a failed plan.
                // An overlay naming another owner stays fail-closed: savePlacement refuses it, so
                // offering a repair would only lead to failing saves (#1172).
                const overlayInvalid = placementState.status === 'INVALID' && options.degradeInvalidPlacement === true
                    && !placementState.issues.some(issue => issue.code === 'owner-mismatch');
                if ((placementState.status === 'INVALID' && !overlayInvalid) || placementState.status === 'UNAVAILABLE') return placementState;
                const placement = placementState.status === 'AVAILABLE' && placementState.data.revision === activation.revision
                    ? placementState.data
                    : null;
                const header: ExternalPlanHeader = {
                    ...latestHeader,
                    revision: activation.revision,
                    title: revision.data.title,
                    startDate: revision.data.startDate,
                    weekCount: revision.data.weekCount,
                    contentHash: activation.contentHash,
                    importedAt: activation.activatedAt,
                    supersededFrom: activation.effectiveFrom,
                };
                candidates.push({
                    header,
                    plan: revision.data,
                    placement,
                    placed: annotateDayOrder(resolvePlacement(revision.data, placement, { fixedActivities }), revision.data, placement),
                    fixedActivities,
                    ...(overlayInvalid ? { placementOverlayInvalid: true as const } : {}),
                });
                break;
            }
        }
        if (candidates.length === 0) {
            // A fallback only: a date some plan already governs is never reconsidered.
            const preStart = await resolvePreStartPlan(
                headerStates.flatMap(state => state.status === 'AVAILABLE' ? [state.data] : []),
                { userId, date, fixedActivities, degradeInvalidPlacement: options.degradeInvalidPlacement === true },
                {
                    activations: planId => cache
                        ? read(cache.activations, planId, () => this.plans.getActivationState(userId, planId))
                        : this.plans.getActivationState(userId, planId),
                    revision: (planId, revision) => cache
                        ? read(cache.revisions, `${planId}:${revision}`, () => this.plans.getRevisionState(userId, planId, revision))
                        : this.plans.getRevisionState(userId, planId, revision),
                    placement: (planId, revision) => cache
                        ? read(cache.placements, `${planId}:${revision}`, () => this.plans.getPlacementState(userId, planId, revision))
                        : this.plans.getPlacementState(userId, planId, revision),
                });
            if (!preStart) return { status: 'MISSING' };
            if ('status' in preStart) return preStart;
            candidates.push(preStart);
        }
        candidates.sort((left, right) => right.header.importedAt.localeCompare(left.header.importedAt)
            || right.header.planId.localeCompare(left.header.planId));
        const active = candidates[0];
        return {
            status: 'AVAILABLE',
            data: active,
            revision: `${active.header.contentHash}:${active.placementOverlayInvalid ? 'invalid-overlay' : active.placement?.updatedAt ?? 'no-overlay'}`,
        };
    }
}

export const activeExternalPlanService = new ActiveExternalPlanService();

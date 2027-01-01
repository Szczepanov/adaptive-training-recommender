/**
 * A coach's unsaved plan (ADR-0055). Pure: every edit returns a new plan. Only
 * `planPublishing.ts` reads or writes, and a draft lives in memory until it is published.
 */
import type { ExternalSessionGating, ExternalSessionModality } from '../engine/models';
import { impliedDate } from '../engine/externalPlacement';
import { MAX_PLAN_WEEKS, planDayOf, weeksNeeded } from '../planShift/rebasePlan';
import { EXTERNAL_PLAN_SCHEMA_V6, type ExternalPlanSessionV6, type ExternalTrainingPlanV6 } from '../sessions/externalPlanV6';
import type { SessionDefinition } from '../sessions/models';
import { addDaysToLocalDateString } from '../utils/localDate';

export interface DraftSessionInput {
    title: string;
    date: string;
    priority: ExternalPlanSessionV6['priority'];
    sport: ExternalSessionModality;
    intensity: ExternalSessionGating['intensity'];
    durationMin: number;
    durationMax: number;
    definition: SessionDefinition;
}

const newSessionId = (): string => `s-${crypto.randomUUID()}`;

export const newPlanId = (): string => `coach-${crypto.randomUUID()}`;

export function emptyPlan(input: { title: string; startDate: string; weekCount: number }): ExternalTrainingPlanV6 {
    return { schema: EXTERNAL_PLAN_SCHEMA_V6, planId: newPlanId(), revision: 1, title: input.title.trim(),
        startDate: input.startDate, weekCount: input.weekCount, restDays: [], sessions: [] } as unknown as ExternalTrainingPlanV6;
}

export const sessionDate = (plan: ExternalTrainingPlanV6, session: ExternalPlanSessionV6): string => impliedDate(plan, session);

const place = (plan: ExternalTrainingPlanV6, session: ExternalPlanSessionV6, date: string): ExternalPlanSessionV6 =>
    ({ ...session, placement: { ...session.placement, ...planDayOf(plan.startDate, date) } });

/** A same-day bundle keeps its order and windows only while nothing about its members changes. */
function withoutBundle(session: ExternalPlanSessionV6): ExternalPlanSessionV6 {
    const { intraday: _intraday, ...plain } = session;
    void _intraday;
    return plain;
}

function unbundle(sessions: readonly ExternalPlanSessionV6[], changed: ExternalPlanSessionV6 | undefined): ExternalPlanSessionV6[] {
    const bundle = changed?.intraday?.bundleId;
    if (!changed || !bundle) return [...sessions];
    return sessions.map(item => item.intraday?.bundleId === bundle && item.placement.week === changed.placement.week ? withoutBundle(item) : item);
}

/** Extends the plan when a session lands after its last week; throws beyond 26 weeks. */
function withSessions(plan: ExternalTrainingPlanV6, sessions: ExternalPlanSessionV6[]): ExternalTrainingPlanV6 {
    const next = { ...plan, sessions };
    return { ...next, weekCount: weeksNeeded(plan.startDate, plan.weekCount, sessions.map(item => sessionDate(next, item))) };
}

function contentOf(input: DraftSessionInput): Pick<ExternalPlanSessionV6, 'title' | 'priority' | 'definition'> & { sport: Pick<ExternalSessionGating, 'modality' | 'intensity' | 'durationMin' | 'durationMax'> } {
    return { title: input.title.trim(), priority: input.priority, definition: input.definition,
        sport: { modality: input.sport, intensity: input.intensity, durationMin: input.durationMin, durationMax: input.durationMax } };
}

export function addSession(plan: ExternalTrainingPlanV6, input: DraftSessionInput): ExternalTrainingPlanV6 {
    const { sport, ...content } = contentOf(input);
    const session: ExternalPlanSessionV6 = {
        id: newSessionId(), ...content,
        placement: { ...planDayOf(plan.startDate, input.date), flexibility: 'preferred', ifMissed: 'carry_forward' },
        gating: { ...sport, environment: 'either', equipment: [] },
    };
    return withSessions(plan, [...plan.sessions, session]);
}

/** Replaces what the form edits and keeps the rest, such as equipment or a coach's fallback. */
export function updateSession(plan: ExternalTrainingPlanV6, sessionId: string, input: DraftSessionInput): ExternalTrainingPlanV6 {
    const { sport, ...content } = contentOf(input);
    const current = plan.sessions.find(item => item.id === sessionId);
    if (!current) return plan;
    const moved = sessionDate(plan, current) !== input.date;
    const sessions = (moved ? unbundle(plan.sessions, current) : plan.sessions).map(item => {
        if (item.id !== sessionId) return item;
        const next = { ...item, ...content, gating: { ...item.gating, ...sport } };
        // The reduced form is a copy of the old content, so it cannot outlive an edit of it.
        const isSameContent = JSON.stringify(item.definition) === JSON.stringify(input.definition);
        const { scaling, ...unscaled } = next;
        return place(plan, isSameContent || !scaling?.reducedDefinition ? next : unscaled, input.date);
    });
    return withSessions(plan, sessions);
}

export function moveSession(plan: ExternalTrainingPlanV6, sessionId: string, date: string): ExternalTrainingPlanV6 {
    const current = plan.sessions.find(item => item.id === sessionId);
    return withSessions(plan, unbundle(plan.sessions, current).map(item => item.id === sessionId ? place(plan, item, date) : item));
}

export function removeSession(plan: ExternalTrainingPlanV6, sessionId: string): ExternalTrainingPlanV6 {
    const current = plan.sessions.find(item => item.id === sessionId);
    return { ...plan, sessions: unbundle(plan.sessions, current).filter(item => item.id !== sessionId) };
}

/** A copy is a new session: it shares no id, replacement link or bundle with the original. */
function copyOf(plan: ExternalTrainingPlanV6, session: ExternalPlanSessionV6, date: string): ExternalPlanSessionV6 {
    const { replacesSessionId: _replaced, ...kept } = withoutBundle(session);
    void _replaced;
    return place(plan, { ...kept, id: newSessionId() }, date);
}

export function copySession(plan: ExternalTrainingPlanV6, sessionId: string, date: string): ExternalTrainingPlanV6 {
    const session = plan.sessions.find(item => item.id === sessionId);
    return session ? withSessions(plan, [...plan.sessions, copyOf(plan, session, date)]) : plan;
}

/** Adds a copy of every session in one week to another; what is already there stays. */
export function copyWeek(plan: ExternalTrainingPlanV6, fromWeek: number, toWeek: number): ExternalTrainingPlanV6 {
    const offset = (toWeek - fromWeek) * 7;
    const copies = plan.sessions.filter(item => item.placement.week === fromWeek)
        .map(item => copyOf(plan, item, addDaysToLocalDateString(sessionDate(plan, item), offset)));
    return withSessions(plan, [...plan.sessions, ...copies]);
}

export const canAddWeek = (plan: ExternalTrainingPlanV6): boolean => plan.weekCount < MAX_PLAN_WEEKS;

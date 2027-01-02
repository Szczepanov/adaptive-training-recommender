/**
 * ADR-0055 automatic shift against the real rules and real transactions: shifting, undoing and
 * restarting, a shift racing a session start, and old app versions reading what it writes.
 */
import { readFileSync } from 'node:fs';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { Timestamp, collection, doc, getDocs, setDoc, type Firestore } from 'firebase/firestore';
import type { ExternalPlanPlacement } from '../engine/models';
import type { PlacementEvent } from '../ledger/placementHistory';
import { executablePlan, executableSession } from '../planShift/executablePlan.testSupport';
import { oldAcceptsPlacementEvent, oldValidateExternalPlanPlacement } from '../planShift/fixtures/placementReaderBefore2027-01-01';
import type { PlacementMeta } from '../planShift/placementMeta';
import type { ExternalTrainingPlanV6 } from '../sessions/externalPlanV6';
import { addDaysToLocalDateString as plus } from '../utils/localDate';

const wiring = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('../firebase', () => ({ getDb: () => wiring.db }));

const emulatorDescribe = process.env.FIRESTORE_EMULATOR_HOST ? describe : describe.skip;
const ATHLETE = 'athlete-a';
const COACH = 'coach-c';
const PLAN = 'synthetic-block';
const MON = '2027-01-04';
const TUE = plus(MON, 1);
const WED = plus(MON, 2);
const THU = plus(MON, 3);
const SAT = plus(MON, 5);

emulatorDescribe('automatic plan shift (real rules and transactions)', () => {
    let environment: RulesTestEnvironment;

    beforeAll(async () => {
        environment = await initializeTestEnvironment({
            projectId: 'demo-plan-shift', firestore: { rules: readFileSync('firestore.rules', 'utf8') },
        });
    });
    afterEach(async () => { await environment.clearFirestore(); });
    afterAll(async () => { await environment.cleanup(); });

    /** A fresh module graph signed in as one person: its own device. */
    async function device(uid: string) {
        vi.resetModules();
        const db = environment.authenticatedContext(uid).firestore() as unknown as Firestore;
        wiring.db = db;
        const [{ planShiftService }, { externalPlanService }, { activeExternalPlanService }, { sessionExecutionService },
            { sessionOccurrenceService }, { coachingSettingsService }, { createCoachWriteContext }, { readPlannedSchedule }, { loadAthleteSummary }] = await Promise.all([
            import('../planShift/planShiftService'), import('../services/externalPlanService'), import('../services/activeExternalPlanService'),
            import('../services/sessionExecutionService'), import('../services/sessionOccurrenceService'), import('../coaching/coachingSettingsService'),
            import('../coaching/coachWrite'), import('../services/ledgerPlannedSchedule'), import('../planShift/athleteSummary')]);
        return {
            db, planShiftService, externalPlanService, activeExternalPlanService, coachingSettingsService, readPlannedSchedule, loadAthleteSummary,
            coach: (area: 'plan' | 'schedule' = 'schedule') => createCoachWriteContext(COACH, area, 'Synthetic change'),
            async active(today: string) {
                const state = await activeExternalPlanService.getActivePlanState(ATHLETE, today);
                if (state.status !== 'AVAILABLE') throw new Error(`No plan on ${today}: ${state.status}`);
                return state.data;
            },
            async dates(today: string) {
                const { placed } = await this.active(today);
                return Object.fromEntries(placed.filter(item => item.status !== 'dropped').map(item => [item.session.id, item.date]));
            },
            async start(sessionId: string, date: string, options: { on?: string; revision?: number; complete?: boolean } = {}) {
                const revision = options.revision ?? 1;
                const stored = await externalPlanService.getRevisionState(ATHLETE, PLAN, revision);
                if (stored.status !== 'AVAILABLE') throw new Error('No revision');
                const { computeContentHash } = await import('../engine/externalPlanHash');
                const ref = { planId: PLAN, revision, sessionId, contentHash: await computeContentHash(stored.data) };
                const occurrence = await sessionOccurrenceService.getOrCreateExternalPlanOccurrence(ATHLETE, date, ref);
                const executionId = `exec-${sessionId}-${options.on ?? date}`;
                await sessionExecutionService.startExecution(ATHLETE, executionId, {
                    sessionSource: { kind: 'external_plan', ...ref }, occurrenceId: occurrence.occurrenceId, date: options.on ?? date });
                if (options.complete) await sessionExecutionService.transitionExecution(ATHLETE, executionId, 'completed', { sessionRpe: 7 });
                return executionId;
            },
        };
    }

    const threeSessions = () => executablePlan([executableSession('a', 1, 'monday'), executableSession('b', 1, 'wednesday'), executableSession('c', 1, 'friday')]);

    async function athleteWith(plan: ExternalTrainingPlanV6, autoShiftEnabled = true) {
        const athlete = await device(ATHLETE);
        const imported = await athlete.externalPlanService.import(ATHLETE, plan);
        expect(imported.status).toBe('AVAILABLE');
        if (autoShiftEnabled) await athlete.coachingSettingsService.save(ATHLETE, { autoShiftEnabled, trainingDays:
            ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'] });
        return athlete;
    }

    async function grantCoach() {
        await environment.withSecurityRulesDisabled(async context => {
            await setDoc(doc(context.firestore() as unknown as Firestore, `users/${ATHLETE}/coach_grants/${COACH}`), {
                userId: ATHLETE, coachUid: COACH, coachName: 'Coach Example', status: 'active', consentVersion: 1, inviteCode: 'a'.repeat(32),
                grantedAt: Timestamp.now(), revokedAt: null, lastChangeId: null });
        });
    }

    async function stored(revision = 1) {
        const result = { overlay: null as ExternalPlanPlacement | null, meta: null as PlacementMeta | null, events: [] as PlacementEvent[] };
        await environment.withSecurityRulesDisabled(async context => {
            const path = `users/${ATHLETE}/external_plans/${PLAN}/revisions/${revision}`;
            const read = async <T>(name: string) => (await getDocs(collection(context.firestore() as unknown as Firestore, `${path}/${name}`))).docs.map(item => item.data() as T);
            result.overlay = (await read<ExternalPlanPlacement>('placement'))[0] ?? null;
            result.meta = (await read<PlacementMeta>('placement_meta'))[0] ?? null;
            result.events = (await read<PlacementEvent>('placement_history')).sort((a, b) => a.recordedAt.localeCompare(b.recordedAt));
        });
        return result;
    }

    const syntheticFixedActivity = (date: string) => ({
        title: 'Synthetic class', date, durationMin: 60, fixed: true, environment: 'indoor' as const, equipment: [], isCompleted: false });

    async function seedActivity(date: string, type = 'strength_training') {
        await environment.withSecurityRulesDisabled(async context => {
            await setDoc(doc(context.firestore() as unknown as Firestore, `users/${ATHLETE}/activities/activity-${date}`), {
                activityId: `activity-${date}`, date, type, durationMin: 50, trainingEffectAerobic: null, trainingEffectAnaerobic: null,
                averageHr: null, activityTrainingLoad: null, intensityTag: 'moderate' });
        });
    }

    it('moves a missed session and the ones after it, records who did, and runs once', async () => {
        const athlete = await athleteWith(threeSessions());
        expect(await athlete.planShiftService.run(ATHLETE, TUE)).toEqual({ kind: 'shifted' });
        expect(await athlete.dates(TUE)).toEqual({ a: TUE, b: THU, c: SAT });
        expect(await athlete.planShiftService.run(ATHLETE, TUE)).toEqual({ kind: 'none' });
        const { overlay, meta, events } = await stored();
        expect(events).toHaveLength(1);
        expect(events[0]).toMatchObject({ origin: 'auto_shift', changedBy: ATHLETE });
        expect(meta).toMatchObject({ placementUpdatedAt: overlay?.updatedAt, setBy: { a: 'auto_shift', b: 'auto_shift', c: 'auto_shift' },
            autoShift: { missedSince: MON, shiftedOn: TUE } });
    });

    it('does nothing when automatic shift is off', async () => {
        const athlete = await athleteWith(threeSessions(), false);
        expect(await athlete.planShiftService.run(ATHLETE, TUE)).toEqual({ kind: 'none' });
        expect((await stored()).overlay).toBeNull();
    });

    it('counts a session done under an earlier revision, and a started one', async () => {
        const athlete = await athleteWith(threeSessions());
        await athlete.start('a', MON, { complete: true });
        await athlete.externalPlanService.import(ATHLETE, { ...threeSessions(), revision: 2, title: 'Second' }, MON);
        expect(await athlete.planShiftService.run(ATHLETE, TUE)).toEqual({ kind: 'none' });
        await athlete.start('b', WED, { revision: 2 });
        expect(await athlete.planShiftService.run(ATHLETE, THU)).toEqual({ kind: 'none' });
    });

    it('moves nothing when a record cannot be read', async () => {
        const athlete = await athleteWith(threeSessions());
        await environment.withSecurityRulesDisabled(async context => {
            await setDoc(doc(context.firestore() as unknown as Firestore, `users/${ATHLETE}/session_executions/broken`), { date: MON });
        });
        expect(await athlete.planShiftService.run(ATHLETE, TUE)).toEqual({ kind: 'not_checked' });
        expect((await stored()).overlay).toBeNull();
    });

    it('asks about an unlinked activity; the answer settles it', async () => {
        const athlete = await athleteWith(threeSessions());
        await seedActivity(MON, 'running');
        await seedActivity(WED);
        await athlete.start('a', MON);
        const asked = await athlete.planShiftService.run(ATHLETE, THU);
        expect(asked).toEqual({ kind: 'confirm', sessions: [{ sessionId: 'b', title: 'Session b', date: WED }] });
        expect((await stored()).overlay).toBeNull();
        expect(await athlete.planShiftService.run(ATHLETE, THU, new Set([`b@${WED}`]))).toEqual({ kind: 'shifted' });
        expect((await athlete.dates(THU)).b).toBe(THU);
    });

    it('a yes marks the session done on its date', async () => {
        const athlete = await athleteWith(threeSessions());
        await seedActivity(MON);
        await athlete.planShiftService.markDone(ATHLETE, TUE, 'a', MON);
        expect(await athlete.planShiftService.run(ATHLETE, TUE)).toEqual({ kind: 'none' });
        const { overlay, meta } = await stored();
        expect(overlay?.assignments).toEqual([{ sessionId: 'a', date: MON, status: 'completed' }]);
        expect(meta).toBeNull();
    });

    describe('I did it', () => {
        it('restores the dates of one missed session', async () => {
            const athlete = await athleteWith(threeSessions());
            await athlete.planShiftService.run(ATHLETE, TUE);
            expect(await athlete.planShiftService.getShiftNotice(ATHLETE, await athlete.active(TUE), TUE))
                .toEqual({ id: expect.any(String), missed: [{ sessionId: 'a', title: 'Session a', date: MON }] });
            await athlete.planShiftService.undoShift(ATHLETE, TUE, ['a']);
            expect(await athlete.dates(TUE)).toEqual({ a: MON, b: WED, c: plus(MON, 4) });
            expect(await athlete.planShiftService.getShiftNotice(ATHLETE, await athlete.active(TUE), TUE)).toBeNull();
            expect((await stored()).meta).toMatchObject({ setBy: {} });
        });

        it('with several missed, keeps shifting the rest', async () => {
            const athlete = await athleteWith(threeSessions());
            await athlete.planShiftService.run(ATHLETE, THU);
            expect(await athlete.dates(THU)).toEqual({ a: THU, b: SAT, c: plus(MON, 7) });
            expect(await athlete.planShiftService.undoShift(ATHLETE, THU, ['a'])).toEqual({ kind: 'shifted' });
            expect(await athlete.dates(THU)).toEqual({ a: MON, b: THU, c: SAT });
            expect((await stored()).meta?.autoShift?.missedSince).toBe(WED);
        });

        it('keeps the coach as the one who set a restored date', async () => {
            const athlete = await athleteWith(threeSessions());
            await grantCoach();
            const coach = await device(COACH);
            await coach.externalPlanService.savePlacement(ATHLETE, { planId: PLAN, revision: 1,
                assignments: [{ sessionId: 'c', date: SAT, status: 'moved', movedFrom: plus(MON, 4) }] }, {}, { expectedUpdatedAt: null, coach: coach.coach() });
            wiring.db = athlete.db;
            await athlete.planShiftService.run(ATHLETE, TUE);
            expect((await stored()).meta?.setBy.c).toBe('auto_shift');
            await athlete.planShiftService.undoShift(ATHLETE, TUE, ['a']);
            expect((await stored()).meta?.setBy).toEqual({ c: 'coach' });
            const exported = await athlete.readPlannedSchedule(ATHLETE, TUE, 'planning', `${TUE}T08:00:00.000Z`);
            expect(exported.data.flatMap(row => row.kind === 'session' ? [[row.sessionId, row.changedByAthlete]] : [])).toEqual([['b', false], ['c', false]]);
        });

        it('stops working once the plan has changed', async () => {
            const athlete = await athleteWith(threeSessions());
            await athlete.planShiftService.run(ATHLETE, TUE);
            const { placement } = await athlete.active(TUE);
            await athlete.externalPlanService.savePlacement(ATHLETE, { planId: PLAN, revision: 1, assignments: placement!.assignments.map(item =>
                item.sessionId === 'c' ? { ...item, date: plus(SAT, 1) } : item) });
            const { meta } = await stored();
            expect(meta?.setBy).toEqual({ a: 'auto_shift', b: 'auto_shift' });
            expect(meta?.autoShift).toBeUndefined();
            await expect(athlete.planShiftService.undoShift(ATHLETE, TUE, ['a'])).rejects.toThrow('The plan changed');
        });
    });

    it('pauses after a week; the coach restarts from a chosen date', async () => {
        await athleteWith(threeSessions());
        await grantCoach();
        const today = plus(MON, 8);
        const coach = await device(COACH);
        expect(await coach.loadAthleteSummary(ATHLETE, today)).toMatchObject({ paused: true, missedCount: 3, today: [] });
        expect(await coach.planShiftService.restartPlan(ATHLETE, today, plus(MON, 9), { coach: coach.coach() })).toEqual({ kind: 'shifted' });
        expect(await coach.dates(today)).toEqual({ a: plus(MON, 9), b: plus(MON, 11), c: plus(MON, 13) });
        expect((await stored()).events[0]).toMatchObject({ origin: 'coach', changedBy: COACH });
        const athlete = await device(ATHLETE);
        expect(await athlete.planShiftService.run(ATHLETE, today)).toEqual({ kind: 'none' });
    });

    it('a plan shifted past its last week still governs, up to its last session', async () => {
        const athlete = await athleteWith(executablePlan([executableSession('a', 1, 'sunday')], { weekCount: 1 }));
        const nextMonday = plus(MON, 7);
        expect(await athlete.planShiftService.run(ATHLETE, nextMonday)).toEqual({ kind: 'shifted' });
        expect(await athlete.dates(nextMonday)).toEqual({ a: nextMonday });
        expect((await athlete.activeExternalPlanService.getActivePlanState(ATHLETE, plus(nextMonday, 1))).status).toBe('MISSING');
    });

    describe('shift against session start', () => {
        it.each([['the same device starts before a pending shift commits', false], ['a second device starts between the evidence read and the commit', true]])(
            '%s: the started session stays', async (_name, isOtherDevice) => {
                const athlete = await athleteWith(threeSessions());
                await athlete.planShiftService.run(ATHLETE, TUE);
                // Wednesday: a (moved to Tuesday) was missed again and opens on Tuesday's stale screen.
                const other = isOtherDevice ? await device(ATHLETE) : athlete;
                const save = athlete.externalPlanService.savePlacement.bind(athlete.externalPlanService);
                let started = false;
                vi.spyOn(athlete.externalPlanService, 'savePlacement').mockImplementation(async (...args) => {
                    if (!started) {
                        started = true;
                        wiring.db = other.db;
                        await other.start('a', TUE, { on: WED });
                        wiring.db = athlete.db;
                    }
                    return save(...args);
                });
                wiring.db = athlete.db;
                expect(await athlete.planShiftService.run(ATHLETE, WED)).toEqual({ kind: 'none' });
                expect(started).toBe(true);
                expect(await athlete.dates(WED)).toEqual({ a: TUE, b: THU, c: SAT });
            });

        it('a shift that commits first rejects a stale start, leaves nothing active, and the new date starts', async () => {
            const athlete = await athleteWith(threeSessions());
            await athlete.planShiftService.run(ATHLETE, TUE);
            await expect(athlete.start('b', WED)).rejects.toMatchObject({ name: 'SessionMovedError' });
            await environment.withSecurityRulesDisabled(async context => {
                const db = context.firestore() as unknown as Firestore;
                expect((await getDocs(collection(db, `users/${ATHLETE}/session_executions`))).size).toBe(0);
                expect((await getDocs(collection(db, `users/${ATHLETE}/session_execution_locks`))).size).toBe(0);
                const occurrences = (await getDocs(collection(db, `users/${ATHLETE}/session_occurrences`))).docs.map(item => item.data().state);
                expect(occurrences).toEqual(['scheduled']);
            });
            await expect(athlete.start('b', THU)).resolves.toBe(`exec-b-${THU}`);
        });

        it('a coach restart cannot move a session the athlete has started', async () => {
            const athlete = await athleteWith(threeSessions());
            await grantCoach();
            const coach = await device(COACH);
            const { movedSessionGuard } = await import('../planShift/planShiftService');
            const active = await coach.active(MON);
            const moved = [{ sessionId: 'a', date: WED, status: 'moved' as const, movedFrom: MON }];
            const verify = await movedSessionGuard(ATHLETE, active, MON, moved);
            wiring.db = athlete.db;
            await athlete.start('a', MON);
            wiring.db = coach.db;
            await expect(coach.externalPlanService.savePlacement(ATHLETE, { planId: PLAN, revision: 1, assignments: moved }, {},
                { coach: coach.coach(), expectedUpdatedAt: null, verify })).rejects.toMatchObject({ name: 'SessionStartedError' });
            expect((await stored()).overlay).toBeNull();
        });
    });

    it('refuses a save based on an overlay that has since changed', async () => {
        const athlete = await athleteWith(threeSessions());
        await athlete.planShiftService.run(ATHLETE, TUE);
        await expect(athlete.externalPlanService.savePlacement(ATHLETE, { planId: PLAN, revision: 1, assignments: [] }, {}, { expectedUpdatedAt: null }))
            .rejects.toMatchObject({ name: 'PlacementChangedError' });
    });

    it('a coach publishes the largest plan over a shifted one, with its dates and a replacement', async () => {
        const days = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday'] as const;
        const sessions = Array.from({ length: 120 }, (_, index) => executableSession(`s${index}`, Math.floor(index / 5) + 1, days[index % 5]));
        await athleteWith(executablePlan(sessions, { weekCount: 26, restDays: Array.from({ length: 26 }, (_, week) => ({ id: `r${week}`, week: week + 1, day: 'sunday' as const })) }));
        await grantCoach();
        const athlete = await device(ATHLETE);
        expect(await athlete.planShiftService.run(ATHLETE, TUE)).toEqual({ kind: 'shifted' });
        const coach = await device(COACH);
        const { rebasePlan } = await import('../planShift/rebasePlan');
        const active = await coach.active(TUE);
        const next = rebasePlan(active.plan, active.placed);
        next.sessions[0] = { ...next.sessions[0], id: 'replacement', replacesSessionId: 's0' };
        const expected = { revision: 1, placementUpdatedAt: active.placement!.updatedAt };
        const assignments = next.sessions.map(item => ({ sessionId: item.id, date: active.placed.find(shown => shown.session.id === (item.replacesSessionId ?? item.id))!.date, status: 'planned' as const }));
        const result = await coach.externalPlanService.import(ATHLETE, next, TUE, { coach: coach.coach('plan'), expected, placement: { assignments } });
        expect(result.status, JSON.stringify(result).slice(0, 400)).toBe('AVAILABLE');
        const before = Object.fromEntries(active.placed.map(item => [item.session.id === 's0' ? 'replacement' : item.session.id, item.date]));
        expect(await coach.dates(TUE)).toEqual(before);
        const stale = await coach.externalPlanService.import(ATHLETE, { ...next, revision: 3 }, TUE, { coach: coach.coach('plan'), expected });
        expect(stale).toMatchObject({ status: 'INVALID', issues: [{ code: 'plan-changed' }] });
        const again = rebasePlan(next, active.placed.filter(item => item.session.id !== 's0'));
        expect((await coach.externalPlanService.import(ATHLETE, again, TUE, { coach: coach.coach('plan') })).status).toBe('AVAILABLE');
    });

    describe('publishing an edited plan', () => {
        async function editor() {
            const coach = await device(COACH);
            return { coach, ...(await import('../coaching/planPublishing')) };
        }

        it('keeps the shown dates, lays out what was missed and saves completed sessions', async () => {
            const athlete = await athleteWith(threeSessions());
            await grantCoach();
            await athlete.planShiftService.run(ATHLETE, TUE);
            await athlete.planShiftService.undoShift(ATHLETE, TUE, ['a']);
            const { coach, openPlanForEditing, publishPlan } = await editor();
            // Thursday: b was missed on Wednesday.
            const opened = await openPlanForEditing(ATHLETE, THU);
            if (opened.kind !== 'ready') throw new Error(opened.kind);
            expect(opened.draft).toMatchObject({ effectiveFrom: THU, laidOut: ['b'], leftBehind: [] });
            expect([...opened.draft.locked]).toEqual(['a']);
            expect(await publishPlan(ATHLETE, THU, opened.draft, coach.coach('plan'))).toEqual({ kind: 'published', revision: 2 });
            expect(await coach.dates(THU)).toEqual({ a: MON, b: THU, c: SAT });
            // The same click repeated after a lost answer is not a conflict; different content is.
            expect(await publishPlan(ATHLETE, THU, opened.draft, coach.coach('plan'))).toEqual({ kind: 'published', revision: 2 });
            const stale = { ...opened.draft, plan: { ...opened.draft.plan, title: 'Something else' } };
            expect(await publishPlan(ATHLETE, THU, stale, coach.coach('plan'))).toEqual({ kind: 'changed' });
        });

        it('starts tomorrow when something was started, before or after opening the editor', async () => {
            const athlete = await athleteWith(threeSessions());
            await grantCoach();
            const { coach, openPlanForEditing, publishPlan } = await editor();
            const before = await openPlanForEditing(ATHLETE, MON);
            if (before.kind !== 'ready') throw new Error(before.kind);
            expect(before.draft.effectiveFrom).toBe(MON);
            wiring.db = athlete.db;
            await athlete.start('a', MON);
            wiring.db = coach.db;
            // The coach had renamed and moved the session that was then started, and renamed another one.
            const edited = { ...before.draft, plan: { ...before.draft.plan, sessions: before.draft.plan.sessions.map(session =>
                session.id === 'a' ? { ...session, title: 'Changed too late', placement: { ...session.placement, week: 2 } }
                    : session.id === 'c' ? { ...session, title: 'Changed in time' } : session) } };
            const refused = await publishPlan(ATHLETE, MON, edited, coach.coach('plan'));
            if (refused.kind !== 'started') throw new Error(refused.kind);
            expect(refused.draft.effectiveFrom).toBe(TUE);
            expect([...refused.draft.locked]).toEqual(['a']);
            const titles = Object.fromEntries(refused.draft.plan.sessions.map(session => [session.id, session.title]));
            expect(titles).toMatchObject({ a: before.draft.plan.sessions.find(session => session.id === 'a')?.title, c: 'Changed in time' });
            expect(refused.draft.plan.sessions.find(session => session.id === 'a')?.placement.week).toBe(1);
            const after = await openPlanForEditing(ATHLETE, MON);
            if (after.kind !== 'ready') throw new Error(after.kind);
            expect(after.draft.effectiveFrom).toBe(TUE);
            expect(after.draft.locked.has('a')).toBe(true);
            expect(await publishPlan(ATHLETE, MON, after.draft, coach.coach('plan'))).toMatchObject({ kind: 'published' });
            expect((await coach.active(MON)).plan.revision).toBe(1);
            expect((await coach.active(TUE)).plan.revision).toBe(2);
        });

        it('a version published for tomorrow can be corrected the same day', async () => {
            const athlete = await athleteWith(threeSessions());
            await grantCoach();
            await athlete.start('a', MON);
            const { coach, openPlanForEditing, publishPlan } = await editor();
            const publishTitled = async (title: string) => {
                const opened = await openPlanForEditing(ATHLETE, MON);
                if (opened.kind !== 'ready') throw new Error(opened.kind);
                expect(opened.draft.effectiveFrom).toBe(TUE);
                expect([...opened.draft.locked]).toEqual(['a']);
                return { from: opened.draft.plan.title, result: await publishPlan(ATHLETE, MON, { ...opened.draft, plan: { ...opened.draft.plan, title } }, coach.coach('plan')) };
            };
            await publishTitled('With a typo');
            expect(await publishTitled('Corrected')).toEqual({ from: 'With a typo', result: { kind: 'published', revision: 3 } });
            expect((await coach.active(MON)).plan.revision).toBe(1);
            expect((await coach.active(TUE)).plan).toMatchObject({ revision: 3, title: 'Corrected' });
        });

        it('a first plan that starts later can be opened and corrected before it starts', async () => {
            await athleteWith(threeSessions());
            await grantCoach();
            const { coach, openPlanForEditing, publishPlan } = await editor();
            const early = plus(MON, -3);
            const opened = await openPlanForEditing(ATHLETE, early);
            if (opened.kind !== 'ready') throw new Error(opened.kind);
            expect(opened.draft).toMatchObject({ effectiveFrom: MON, laidOut: [], leftBehind: [], unplaced: [] });
            expect(await publishPlan(ATHLETE, early, opened.draft, coach.coach('plan'))).toEqual({ kind: 'published', revision: 2 });
            expect((await coach.active(MON)).plan.revision).toBe(2);
        });

        it('keeps a session on a day that also has a fixed activity', async () => {
            const athlete = await athleteWith(threeSessions());
            await grantCoach();
            await athlete.externalPlanService.savePlacement(ATHLETE, { planId: PLAN, revision: 1,
                assignments: [{ sessionId: 'b', date: THU, status: 'moved', movedFrom: WED }] });
            const { fixedActivityService } = await import('../services/fixedActivityService');
            await fixedActivityService.createActivity(ATHLETE, syntheticFixedActivity(THU));
            const { coach, openPlanForEditing, publishPlan } = await editor();
            const opened = await openPlanForEditing(ATHLETE, MON);
            if (opened.kind !== 'ready') throw new Error(opened.kind);
            expect(await publishPlan(ATHLETE, MON, opened.draft, coach.coach('plan'))).toMatchObject({ kind: 'published' });
            const fixed = await fixedActivityService.getActivitiesInRangeState(ATHLETE, MON, SAT);
            if (fixed.status !== 'AVAILABLE') throw new Error(fixed.status);
            const shown = await coach.activeExternalPlanService.getActivePlanState(ATHLETE, MON, fixed.data);
            expect(shown.status === 'AVAILABLE' && shown.data.placed.find(item => item.session.id === 'b')?.date).toBe(THU);
        });

        it('republishing keeps sessions moved ahead of the start on their dates and order, startable from the new version only', async () => {
            const athlete = await athleteWith(threeSessions(), false);
            await grantCoach();
            const early = plus(MON, -2);
            await athlete.externalPlanService.savePlacement(ATHLETE, { planId: PLAN, revision: 1, assignments: [
                { sessionId: 'a', date: early, status: 'moved', movedFrom: MON, dayOrder: 2 },
                { sessionId: 'b', date: early, status: 'moved', movedFrom: WED, dayOrder: 1 }] });
            expect(await athlete.dates(early)).toEqual({ a: early, b: early, c: plus(MON, 4) });
            const { coach, openPlanForEditing, publishPlan } = await editor();
            const opened = await openPlanForEditing(ATHLETE, early);
            if (opened.kind !== 'ready') throw new Error(opened.kind);
            expect(opened.draft.plan.startDate).toBe(plus(MON, -7));
            expect(await publishPlan(ATHLETE, early, opened.draft, coach.coach('plan'))).toEqual({ kind: 'published', revision: 2 });
            wiring.db = athlete.db;
            expect(await athlete.dates(early)).toEqual({ a: early, b: early, c: plus(MON, 4) });
            const { placement, plan } = await athlete.active(early);
            expect(plan.revision).toBe(2);
            expect(Object.fromEntries(placement?.assignments.map(item => [item.sessionId, item.dayOrder]) ?? [])).toMatchObject({ a: 2, b: 1 });
            await expect(athlete.start('a', early)).rejects.toMatchObject({ name: 'SessionMovedError' });
            await expect(athlete.start('b', early, { revision: 2 })).resolves.toBe(`exec-b-${early}`);
        });

        it.each([['Sunday', -1], ['Monday', 0]])(
            'a session moved ahead and not done is shifted on %s, also after two republishes', async (_day, offset) => {
                const athlete = await athleteWith(threeSessions());
                await grantCoach();
                const early = plus(MON, -2);
                const today = plus(MON, offset);
                await athlete.externalPlanService.savePlacement(ATHLETE, { planId: PLAN, revision: 1, assignments: [
                    { sessionId: 'a', date: early, status: 'moved', movedFrom: MON }] });
                const { coach, openPlanForEditing, publishPlan } = await editor();
                for (const revision of [2, 3]) {
                    const opened = await openPlanForEditing(ATHLETE, early);
                    if (opened.kind !== 'ready') throw new Error(opened.kind);
                    expect(await publishPlan(ATHLETE, early, opened.draft, coach.coach('plan'))).toEqual({ kind: 'published', revision });
                }
                wiring.db = athlete.db;
                expect((await athlete.dates(early)).a).toBe(early);
                expect(await athlete.planShiftService.run(ATHLETE, today)).toEqual({ kind: 'shifted' });
                expect((await athlete.dates(today)).a).toBe(today);
            });

        it('a version imported ahead of its start can be republished effective today', async () => {
            const athlete = await device(ATHLETE);
            const early = plus(MON, -2);
            expect((await athlete.externalPlanService.import(ATHLETE, threeSessions(), early)).status).toBe('AVAILABLE');
            await grantCoach();
            const { coach, openPlanForEditing, publishPlan } = await editor();
            const opened = await openPlanForEditing(ATHLETE, early);
            if (opened.kind !== 'ready') throw new Error(opened.kind);
            expect(opened.draft.effectiveFrom).toBe(early);
            expect(await publishPlan(ATHLETE, early, opened.draft, coach.coach('plan'))).toEqual({ kind: 'published', revision: 2 });
        });

        async function movedAheadThenStarted() {
            const athlete = await athleteWith(threeSessions(), false);
            await grantCoach();
            const early = plus(MON, -2);
            await athlete.externalPlanService.savePlacement(ATHLETE, { planId: PLAN, revision: 1,
                assignments: [{ sessionId: 'a', date: early, status: 'moved', movedFrom: MON }] });
            const publishing = await editor();
            const opened = await publishing.openPlanForEditing(ATHLETE, early);
            if (opened.kind !== 'ready') throw new Error(opened.kind);
            wiring.db = athlete.db;
            await athlete.start('a', early);
            wiring.db = publishing.coach.db;
            return { athlete, early, draft: opened.draft, ...publishing };
        }

        it('does not replace a session moved ahead that was started after the draft opened', async () => {
            const { athlete, early, draft, coach, publishPlan } = await movedAheadThenStarted();
            // The coach removed the session that the athlete has meanwhile started.
            const edited = { ...draft, plan: { ...draft.plan, sessions: draft.plan.sessions.filter(session => session.id !== 'a') } };
            const refused = await publishPlan(ATHLETE, early, edited, coach.coach('plan'));
            if (refused.kind !== 'started') throw new Error(refused.kind);
            expect(refused.draft.effectiveFrom >= draft.effectiveFrom).toBe(true);
            expect([...refused.draft.locked]).toContain('a');
            expect(refused.draft.plan.sessions.map(session => session.id)).toContain('a');
            expect(await publishPlan(ATHLETE, early, refused.draft, coach.coach('plan'))).toEqual({ kind: 'published', revision: 2 });
            wiring.db = athlete.db;
            expect((await athlete.dates(early)).a).toBe(early);
        });

        it('a pasted plan taking effect later does not replace a started session moved ahead', async () => {
            const { early, coach } = await movedAheadThenStarted();
            const { importPastedPlan } = await import('../coaching/planPublishing');
            const pasted = { ...threeSessions(), revision: 2 };
            expect(await importPastedPlan(ATHLETE, early, pasted, MON, coach.coach('plan'))).toEqual({ kind: 'ahead_started' });
        });

        async function movedAheadOnSaturday() {
            const athlete = await athleteWith(threeSessions(), false);
            await grantCoach();
            const early = plus(MON, -2);
            await athlete.externalPlanService.savePlacement(ATHLETE, { planId: PLAN, revision: 1,
                assignments: [{ sessionId: 'a', date: early, status: 'moved', movedFrom: MON }] });
            return { athlete, early, sunday: plus(MON, -1) };
        }

        it('keeps a started session on its date although the draft was laid out to start later', async () => {
            const { athlete, early, sunday } = await movedAheadOnSaturday();
            const { coach, openPlanForEditing, publishPlan } = await editor();
            const opened = await openPlanForEditing(ATHLETE, sunday);
            if (opened.kind !== 'ready') throw new Error(opened.kind);
            expect(opened.draft.plan.startDate).toBe(MON);
            wiring.db = athlete.db;
            await athlete.start('a', early, { on: sunday });
            wiring.db = coach.db;
            const refused = await publishPlan(ATHLETE, sunday, opened.draft, coach.coach('plan'));
            if (refused.kind !== 'started') throw new Error(refused.kind);
            expect(refused.draft.plan.startDate).toBe(plus(MON, -7));
            expect(await publishPlan(ATHLETE, sunday, refused.draft, coach.coach('plan'))).toEqual({ kind: 'published', revision: 2 });
            wiring.db = athlete.db;
            const state = await athlete.activeExternalPlanService.getActivePlanState(ATHLETE, early);
            expect(state.status === 'AVAILABLE' && state.data.placed.filter(item => item.date === early).map(item => item.session.id)).toEqual(['a']);
            // Laying `a` out again had moved the others on; they stay where the draft put them.
            expect(await athlete.dates(MON)).toMatchObject({ b: plus(MON, 4), c: plus(MON, 6) });
        });

        it('a pasted version is refused on the day after, when no plan governs that day, but an unrelated plan is not', async () => {
            const { athlete, early, sunday } = await movedAheadOnSaturday();
            const { coach, importPastedPlan } = await editor();
            wiring.db = athlete.db;
            await athlete.start('a', early, { on: sunday });
            wiring.db = coach.db;
            expect(await importPastedPlan(ATHLETE, sunday, { ...threeSessions(), revision: 2 }, MON, coach.coach('plan')))
                .toEqual({ kind: 'ahead_started' });
            expect(await importPastedPlan(ATHLETE, sunday, { ...threeSessions(), planId: 'another-block' }, plus(MON, 14), coach.coach('plan')))
                .toMatchObject({ kind: 'result', result: { status: 'AVAILABLE' } });
        });

        it('a pasted version is not refused for a session moved ahead that was started on an earlier day', async () => {
            const { athlete, early, sunday } = await movedAheadOnSaturday();
            const { coach, importPastedPlan } = await editor();
            wiring.db = athlete.db;
            await athlete.start('a', early);
            wiring.db = coach.db;
            expect(await importPastedPlan(ATHLETE, sunday, { ...threeSessions(), revision: 2 }, MON, coach.coach('plan')))
                .toMatchObject({ kind: 'result', result: { status: 'AVAILABLE' } });
        });

        it('a pasted version is refused when the session moved ahead is started just before it commits', async () => {
            const { athlete, early, sunday } = await movedAheadOnSaturday();
            const { coach, importPastedPlan } = await editor();
            const commit = coach.externalPlanService.import.bind(coach.externalPlanService);
            vi.spyOn(coach.externalPlanService, 'import').mockImplementationOnce(async (...args) => {
                wiring.db = athlete.db;
                await athlete.start('a', early, { on: sunday });
                wiring.db = coach.db;
                return commit(...args);
            });
            expect(await importPastedPlan(ATHLETE, sunday, { ...threeSessions(), revision: 2 }, MON, coach.coach('plan')))
                .toEqual({ kind: 'ahead_started' });
        });

        it('a stale screen cannot start a session that a new version has replaced', async () => {
            const athlete = await athleteWith(threeSessions());
            await grantCoach();
            const { coach, openPlanForEditing, publishPlan } = await editor();
            const opened = await openPlanForEditing(ATHLETE, MON);
            if (opened.kind !== 'ready') throw new Error(opened.kind);
            const moved = { ...opened.draft.plan, sessions: opened.draft.plan.sessions.map(session => session.id === 'a'
                ? { ...session, placement: { ...session.placement, preferredDay: 'tuesday' as const } } : session) };
            expect(await publishPlan(ATHLETE, MON, { ...opened.draft, plan: moved }, coach.coach('plan'))).toMatchObject({ kind: 'published' });
            wiring.db = athlete.db;
            await expect(athlete.start('a', MON)).rejects.toMatchObject({ name: 'SessionMovedError' });
            await expect(athlete.start('a', TUE, { revision: 2 })).resolves.toBe(`exec-a-${TUE}`);
        });

        it('a new version that is in effect but starts next week leaves this week startable', async () => {
            const athlete = await athleteWith(threeSessions(), false);
            const nextWeek = { ...threeSessions(), revision: 2, startDate: plus(MON, 7) };
            expect((await athlete.externalPlanService.import(ATHLETE, nextWeek, MON)).status).toBe('AVAILABLE');
            expect((await athlete.active(MON)).plan.revision).toBe(1);
            await expect(athlete.start('a', MON)).resolves.toBe(`exec-a-${MON}`);
            await expect(athlete.start('a', plus(MON, 7))).rejects.toMatchObject({ name: 'SessionMovedError' });
        });

        it('finds the version in charge among several newer ones', async () => {
            const athlete = await athleteWith(threeSessions(), false);
            const nextWeek = plus(MON, 7);
            for (const [revision, startDate] of [[2, nextWeek], [3, MON], [4, nextWeek]] as const) {
                expect((await athlete.externalPlanService.import(ATHLETE, { ...threeSessions(), revision, startDate }, MON)).status).toBe('AVAILABLE');
            }
            expect((await athlete.active(MON)).plan.revision).toBe(3);
            await expect(athlete.start('a', MON)).rejects.toMatchObject({ name: 'SessionMovedError' });
            await expect(athlete.start('a', MON, { revision: 3 })).resolves.toBe(`exec-a-${MON}`);
        });

        it('a shorter version that has ended gives the plan back to the longer one', async () => {
            const athlete = await athleteWith(executablePlan([executableSession('a', 1, 'monday'), executableSession('late', 3, 'monday')]), false);
            const short = executablePlan([executableSession('a', 1, 'monday')], { revision: 2, weekCount: 1 });
            expect((await athlete.externalPlanService.import(ATHLETE, short, MON)).status).toBe('AVAILABLE');
            const inWeekThree = plus(MON, 14);
            expect((await athlete.active(inWeekThree)).plan.revision).toBe(1);
            await expect(athlete.start('late', inWeekThree)).resolves.toBe(`exec-late-${inWeekThree}`);
        });

        it('does not lay missed sessions over a different plan that starts later', async () => {
            const athlete = await athleteWith(executablePlan([executableSession('a', 1, 'thursday'), executableSession('b', 1, 'friday')], { weekCount: 1 }));
            await grantCoach();
            const nextMonday = plus(MON, 7);
            expect((await athlete.externalPlanService.import(ATHLETE, { ...threeSessions(), planId: 'next-block', startDate: nextMonday })).status).toBe('AVAILABLE');
            const { coach, openPlanForEditing, publishPlan } = await editor();
            const sunday = plus(MON, 6);
            const opened = await openPlanForEditing(ATHLETE, sunday);
            if (opened.kind !== 'ready') throw new Error(opened.kind);
            expect(opened.draft.plan.weekCount).toBe(1);
            expect(opened.draft.leftBehind).toEqual(['a', 'b']);
            await publishPlan(ATHLETE, sunday, opened.draft, coach.coach('plan'));
            expect((await coach.active(nextMonday)).plan.planId).toBe('next-block');

            // This plan is now the newest import; the one that follows it is still protected.
            const again = await openPlanForEditing(ATHLETE, sunday);
            expect(again).toMatchObject({ kind: 'ready', draft: { otherPlanFrom: nextMonday, plan: { weekCount: 1 } } });
        });

        it('refuses a draft opened yesterday and one that no longer validates', async () => {
            await athleteWith(threeSessions());
            await grantCoach();
            const { coach, openPlanForEditing, publishPlan } = await editor();
            const opened = await openPlanForEditing(ATHLETE, MON);
            if (opened.kind !== 'ready') throw new Error(opened.kind);
            expect(await publishPlan(ATHLETE, TUE, opened.draft, coach.coach('plan'))).toEqual({ kind: 'changed' });
            expect(await publishPlan(ATHLETE, MON, { ...opened.draft, plan: { ...opened.draft.plan, title: '' } }, coach.coach('plan'))).toMatchObject({ kind: 'invalid' });
        });

        it('a new plan opened before they started something does not replace today', async () => {
            const athlete = await athleteWith(threeSessions());
            await grantCoach();
            const { coach, openNewPlan, publishPlan } = await editor();
            const draft = await openNewPlan(ATHLETE, MON, { ...threeSessions(), planId: 'another-block' });
            expect(draft.effectiveFrom).toBe(MON);
            wiring.db = athlete.db;
            await athlete.start('a', MON);
            wiring.db = coach.db;
            const refused = await publishPlan(ATHLETE, MON, draft, coach.coach('plan'));
            if (refused.kind !== 'started') throw new Error(refused.kind);
            expect(refused.draft.effectiveFrom).toBe(TUE);
            expect(await publishPlan(ATHLETE, MON, refused.draft, coach.coach('plan'))).toMatchObject({ kind: 'published' });
            expect((await coach.active(MON)).plan.planId).toBe(PLAN);
        });

        it('a first plan and a pasted one never take over a day already trained', async () => {
            const athlete = await athleteWith(threeSessions());
            await grantCoach();
            await athlete.start('a', MON, { complete: true });
            const { coach, importPastedPlan, openNewPlan, publishPlan } = await editor();
            const other = { ...threeSessions(), planId: 'another-block' };
            const draft = await openNewPlan(ATHLETE, MON, other);
            expect(draft.effectiveFrom).toBe(TUE);
            expect(await importPastedPlan(ATHLETE, MON, other, MON, coach.coach('plan'))).toEqual({ kind: 'started', effectiveFrom: TUE });
            expect(await publishPlan(ATHLETE, MON, draft, coach.coach('plan'))).toEqual({ kind: 'published', revision: 1 });
            expect((await coach.active(MON)).plan.planId).toBe(PLAN);
            expect((await coach.active(TUE)).plan.planId).toBe('another-block');
            const pasted = await importPastedPlan(ATHLETE, MON, { ...other, revision: 2 }, TUE, coach.coach('plan'));
            expect(pasted).toMatchObject({ kind: 'result', result: { status: 'AVAILABLE' } });
        });
    });

    it('an old app version can read every overlay and history event the new paths write', async () => {
        const athlete = await athleteWith(executablePlan([executableSession('a', 1, 'monday', { ifMissed: 'drop' }), executableSession('b', 1, 'tuesday'), executableSession('c', 1, 'friday')]));
        await grantCoach();
        await athlete.planShiftService.run(ATHLETE, WED);
        await athlete.planShiftService.undoShift(ATHLETE, WED, ['b']);
        const coach = await device(COACH);
        await coach.planShiftService.restartPlan(ATHLETE, SAT, SAT, { coach: coach.coach() });
        const active = await coach.active(SAT);
        const { rebasePlan } = await import('../planShift/rebasePlan');
        const next = rebasePlan(active.plan, active.placed);
        await coach.externalPlanService.import(ATHLETE, next, SAT, { coach: coach.coach('plan'),
            placement: { assignments: [{ sessionId: 'b', date: TUE, status: 'completed' }] } });
        let count = 0;
        for (const revision of [1, 2]) {
            const { overlay, events } = await stored(revision);
            expect(oldValidateExternalPlanPlacement(overlay)).toMatchObject({ isValid: true });
            for (const event of events) {
                count += 1;
                expect(oldAcceptsPlacementEvent(event, ATHLETE, PLAN, revision)).toBe(true);
            }
        }
        expect(count).toBeGreaterThanOrEqual(5);
    });
});

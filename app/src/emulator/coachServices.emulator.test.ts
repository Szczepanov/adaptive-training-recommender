/**
 * ADR-0055: the real coach services against the real rules. The mocked unit tests cannot prove
 * that a service's transaction or batch is actually allowed, so each flow here commits.
 */
import { readFileSync } from 'node:fs';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { Timestamp, doc, setDoc, type Firestore } from 'firebase/firestore';

const wiring = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('../firebase', () => ({ getDb: () => wiring.db }));

import { createCoachWriteContext } from '../coaching/coachWrite';
import { coachingSettingsService } from '../coaching/coachingSettingsService';
import { getGrantState, listActiveGrants, listRecentChanges, revokeGrant } from '../coaching/grantService';
import { acceptInvite, cancelInvite, createInvite, listInvitesForCoach } from '../coaching/inviteService';
import type { CoachChangeArea } from '../coaching/models';
import type { UserGoal } from '../engine/models';
import { applyEstimated1RmEdit } from '../components/preferences/estimated1RmEdit';
import { releaseRetainedReads } from '../services/firestoreReadRetention';
import { goalService } from '../services/goalService';
import { preferencesService } from '../services/preferencesService';
import { createDefaultTrainingSettings, trainingSettingsService } from '../services/trainingSettingsService';

const emulatorDescribe = process.env.FIRESTORE_EMULATOR_HOST ? describe : describe.skip;
const ATHLETE = 'athlete-a';
const COACH = 'coach-c';
const NOW = '2027-01-04T08:00:00.000Z';

const goalInput = { category: 'mid-term' as const, domain: 'strength' as const, title: 'Synthetic goal', priority: 3, status: 'active' as const };
const preferences = {
    userId: ATHLETE, preferredRecoveryStyle: 'mixed', defaultWeekdayTimeMin: 45, defaultWeekendTimeMin: 60,
    preferredTimeOfDay: 'flexible', preferredModalities: [], deprioritizedModalities: [], avoidedModalities: [],
    unavailableModalities: [], explanationVerbosity: 'detailed', conservativeBias: false,
    preferredUnits: { distance: 'km', weight: 'kg', temperature: 'celsius' },
    schemaVersion: 1, createdAt: NOW, updatedAt: NOW,
};

emulatorDescribe('coach services (real rules)', () => {
    let environment: RulesTestEnvironment;

    beforeAll(async () => {
        environment = await initializeTestEnvironment({
            projectId: 'demo-coach-services',
            firestore: { rules: readFileSync('firestore.rules', 'utf8') },
        });
    });

    afterEach(async () => {
        releaseRetainedReads();
        await environment.clearFirestore();
    });

    afterAll(async () => {
        await environment.cleanup();
    });

    function signIn(uid: string): void {
        releaseRetainedReads();
        wiring.db = environment.authenticatedContext(uid).firestore() as unknown as Firestore;
    }

    async function seedProfiles(): Promise<void> {
        await environment.withSecurityRulesDisabled(async context => {
            const db = context.firestore() as unknown as Firestore;
            await setDoc(doc(db, `users/${ATHLETE}/preferences/profile`), preferences);
            await setDoc(doc(db, `users/${ATHLETE}/trainingSettings/profile`), createDefaultTrainingSettings(ATHLETE, NOW));
        });
    }

    async function invite(): Promise<string> {
        signIn(COACH);
        return (await createInvite(COACH, 'Coach Example')).code;
    }

    async function connect(): Promise<void> {
        const code = await invite();
        signIn(ATHLETE);
        await acceptInvite(ATHLETE, code, 'Athlete A');
        signIn(COACH);
    }

    /** `createGoal` returns the stored id, which `UserGoal` does not declare. */
    const addGoal = async () => await goalService.createGoal(ATHLETE, goalInput, context('goals')) as UserGoal & { id: string };

    const context = (area: CoachChangeArea) => createCoachWriteContext(COACH, area, 'Synthetic change');

    it('invite, accept, then the first coach goal write and a later update', async () => {
        await connect();

        const goal = await addGoal();
        const renamed = await goalService.updateGoal(ATHLETE, goal.id, { title: 'Renamed goal' }, context('goals'));
        await goalService.archiveGoal(ATHLETE, goal.id, context('goals'));

        expect(renamed.title).toBe('Renamed goal');
        expect(await goalService.getGoal(ATHLETE, goal.id)).toMatchObject({ title: 'Renamed goal', status: 'archived' });
        const invites = await listInvitesForCoach(COACH);
        expect(invites.status === 'AVAILABLE' && invites.data).toMatchObject([{ status: 'accepted', acceptedBy: ATHLETE, athleteName: 'Athlete A' }]);
        signIn(ATHLETE);
        const changes = await listRecentChanges(ATHLETE);
        expect(changes.status === 'AVAILABLE' && changes.data).toHaveLength(3);
        const grants = await listActiveGrants(ATHLETE);
        expect(grants.status === 'AVAILABLE' && grants.data).toMatchObject([{ coachUid: COACH }]);
    });

    it('denies writes after revocation, and a new invite restores them', async () => {
        await connect();
        const goal = await addGoal();

        signIn(ATHLETE);
        await revokeGrant(ATHLETE, COACH);
        signIn(COACH);
        await expect(goalService.createGoal(ATHLETE, goalInput, context('goals'))).rejects.toThrow();
        await expect(goalService.updateGoal(ATHLETE, goal.id, { title: 'No' }, context('goals'))).rejects.toThrow();
        await expect(coachingSettingsService.save(ATHLETE, { autoShiftEnabled: true, trainingDays: ['monday'] }, context('schedule')))
            .rejects.toThrow();
        expect(await getGrantState(ATHLETE, COACH)).toMatchObject({ status: 'AVAILABLE', data: { status: 'revoked' } });

        await connect();
        await expect(goalService.updateGoal(ATHLETE, goal.id, { title: 'Back again' }, context('goals'))).resolves.toMatchObject({ title: 'Back again' });
    });

    it('lets the coach end their own access', async () => {
        await connect();
        await revokeGrant(ATHLETE, COACH);
        expect(await getGrantState(ATHLETE, COACH)).toMatchObject({ data: { status: 'revoked' } });
    });

    it('reports why an invite cannot be accepted', async () => {
        const cancelled = await invite();
        await cancelInvite(cancelled);
        const used = await invite();
        const own = await invite();
        const expired = 'e'.repeat(32);
        await environment.withSecurityRulesDisabled(async seeded => {
            await setDoc(doc(seeded.firestore() as unknown as Firestore, `coach_invites/${expired}`), {
                coachUid: COACH, coachName: 'Coach Example', status: 'open', createdAt: Timestamp.now(),
                expiresAt: Timestamp.fromMillis(Date.now() - 1000), acceptedBy: null, athleteName: null,
            });
        });

        await expect(acceptInvite(COACH, own, 'Coach')).rejects.toMatchObject({ code: 'own' });
        signIn(ATHLETE);
        await acceptInvite(ATHLETE, used, 'Athlete A');
        await expect(acceptInvite(ATHLETE, own, 'Athlete A')).rejects.toMatchObject({ code: 'already_active' });
        await expect(acceptInvite(ATHLETE, used, 'Athlete A')).rejects.toMatchObject({ code: 'used' });
        signIn('athlete-b');
        // Who used it is not theirs to read.
        await expect(acceptInvite('athlete-b', used, 'Athlete B')).rejects.toMatchObject({ code: 'denied' });
        await expect(acceptInvite('athlete-b', cancelled, 'Athlete B')).rejects.toMatchObject({ code: 'cancelled' });
        await expect(acceptInvite('athlete-b', expired, 'Athlete B')).rejects.toMatchObject({ code: 'expired' });
        await expect(acceptInvite('athlete-b', 'f'.repeat(32), 'Athlete B')).rejects.toMatchObject({ code: 'missing' });
    });

    it('updates training setup, preferences and maxes, and reads them back', async () => {
        await seedProfiles();
        await connect();

        await trainingSettingsService.updateTrainingSettings(ATHLETE, { equipment: { free_weights: true } }, context('setup'));
        await preferencesService.updateAsCoach(ATHLETE, { defaultWeekdayTimeMin: 50 }, context('setup'));
        await preferencesService.updateAsCoach(ATHLETE, {
            performanceProfile: current => applyEstimated1RmEdit(current, 'front_squat', '100', NOW, 'coach'),
        }, context('maxes'));

        const settings = await trainingSettingsService.peekTrainingSettingsState(ATHLETE);
        expect(settings.status === 'AVAILABLE' && settings.data.equipment.free_weights).toBe(true);
        const saved = await preferencesService.getPreferencesState(ATHLETE);
        expect(saved.status === 'AVAILABLE' && saved.data).toMatchObject({
            defaultWeekdayTimeMin: 50,
            performanceProfile: { estimated1RmKg: { front_squat: 100 }, estimated1RmSources: { front_squat: { source: 'coach' } } },
        });

        releaseRetainedReads();
        await preferencesService.updateAsCoach(ATHLETE, { clearedEstimated1RmIds: ['front_squat'] }, context('maxes'));
        const cleared = await preferencesService.getPreferences(ATHLETE);
        expect(cleared?.performanceProfile).toEqual({});
    });

    it('does not create a profile for an athlete who has none', async () => {
        await connect();

        await expect(trainingSettingsService.updateTrainingSettings(ATHLETE, { defaults: { weekdayMaxMinutes: 30 } }, context('setup')))
            .rejects.toThrow('Ask them to open the app once.');
        await expect(preferencesService.updateAsCoach(ATHLETE, { defaultWeekdayTimeMin: 50 }, context('setup')))
            .rejects.toThrow('Ask them to open the app once.');
    });

    it('saves coaching settings as coach and as athlete, keeping createdAt', async () => {
        await connect();
        await coachingSettingsService.save(ATHLETE, { autoShiftEnabled: true, trainingDays: ['monday', 'friday'] }, context('schedule'));
        const first = await coachingSettingsService.getState(ATHLETE);
        expect(first).toMatchObject({ status: 'AVAILABLE', data: { autoShiftEnabled: true, trainingDays: ['monday', 'friday'] } });

        signIn(ATHLETE);
        await coachingSettingsService.save(ATHLETE, { autoShiftEnabled: false, trainingDays: ['tuesday'] });
        const second = await coachingSettingsService.getState(ATHLETE);

        expect(second).toMatchObject({ status: 'AVAILABLE', data: { autoShiftEnabled: false, trainingDays: ['tuesday'] } });
        expect(first.status === 'AVAILABLE' && second.status === 'AVAILABLE'
            && second.data.createdAt.isEqual(first.data.createdAt)).toBe(true);
    });
});

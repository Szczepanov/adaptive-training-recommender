/**
 * ADR-0055: athlete-granted coach access at the rules boundary.
 *
 * Covers every readable and writable collection for the five principals, the attribution
 * rule (each coach commit needs a change record that did not exist before), the invite and
 * grant lifecycle, and the evaluation limits of the largest coach plan import.
 */
import { readFileSync } from 'node:fs';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import {
    Timestamp, collection, deleteDoc, doc, getDoc, getDocs, query, serverTimestamp, setDoc, updateDoc, where, writeBatch,
    type DocumentData, type Firestore, type WriteBatch,
} from 'firebase/firestore';

const emulatorDescribe = process.env.FIRESTORE_EMULATOR_HOST ? describe : describe.skip;
let env: RulesTestEnvironment;

const ATHLETE = 'athlete-a';
const COACH = 'coach-c';
const REVOKED = 'coach-revoked';
const STRANGER = 'stranger-s';
const CODE = 'a'.repeat(32);
const OLD_CODE = 'b'.repeat(32);
const ISO = '2026-12-01T08:00:00.000Z';
const HASH = 'c'.repeat(64);
const root = `users/${ATHLETE}`;
const grantPath = (coach: string) => `${root}/coach_grants/${coach}`;

type Area = 'goals' | 'setup' | 'maxes' | 'plan' | 'schedule';
const dbOf = (uid: string | null): Firestore => (uid === null
    ? env.unauthenticatedContext() : env.authenticatedContext(uid)).firestore() as unknown as Firestore;

async function seed(documents: Record<string, DocumentData>): Promise<void> {
    await env.withSecurityRulesDisabled(async context => {
        const db = context.firestore() as unknown as Firestore;
        for (const [path, data] of Object.entries(documents)) await setDoc(doc(db, path), data);
    });
}

const grant = (coachUid: string, status: 'active' | 'revoked', extra: DocumentData = {}) => ({
    userId: ATHLETE, coachUid, coachName: 'Coach Example', status, consentVersion: 1, inviteCode: OLD_CODE,
    grantedAt: Timestamp.now(), revokedAt: status === 'active' ? null : Timestamp.now(), lastChangeId: null, ...extra,
});
const invite = (extra: DocumentData = {}) => ({
    coachUid: COACH, coachName: 'Coach Example', status: 'open', createdAt: Timestamp.now(),
    expiresAt: Timestamp.fromMillis(Date.now() + 3_600_000), acceptedBy: null, athleteName: null, ...extra,
});
const change = (area: Area, coachUid = COACH) => ({
    userId: ATHLETE, coachUid, area, summary: 'Synthetic change', createdAt: serverTimestamp(),
});

/** One attributed coach commit: the record, the grant pointer, and the writes under test. */
function coachCommit(area: Area, changeId: string, stage: (batch: WriteBatch, db: Firestore) => void, uid = COACH): Promise<void> {
    const db = dbOf(uid);
    const batch = writeBatch(db);
    batch.set(doc(db, `${root}/coach_changes/${changeId}`), change(area, uid));
    batch.update(doc(db, grantPath(uid)), { lastChangeId: changeId });
    stage(batch, db);
    return batch.commit();
}

const goal = { userId: ATHLETE, title: 'Synthetic goal', status: 'active', createdAt: ISO, updatedAt: ISO };
const preferences = { userId: ATHLETE, defaultWeekdayTimeMin: 45, defaultWeekendTimeMin: 60, createdAt: ISO, updatedAt: ISO };
const equipment = { free_weights: false, cable_machine: true, treadmill: false, indoor_bike: true, pullup_bar: false };
const guardrails = { avoid_high_impact: false, avoid_heavy_lower_body: false, avoid_overhead_pressing: false, avoid_heavy_spinal_loading: false };
const defaults = { weekdayMaxMinutes: 60, weekendMaxMinutes: null, environment: 'either' };
const trainingSettings = { userId: ATHLETE, schemaVersion: 3, equipment, guardrails, defaults, injuries: [], migration: { legacyReviewed: true }, createdAt: ISO, updatedAt: ISO };
const settings = () => ({ userId: ATHLETE, autoShiftEnabled: true, trainingDays: ['monday', 'friday'], createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
const header = (revision: number) => ({
    userId: ATHLETE, planId: 'block', revision, title: 'Synthetic block', startDate: '2027-01-04', weekCount: 26,
    contentHash: HASH, importedAt: ISO, supersededFrom: '2027-01-04', updatedAt: ISO,
});
const activation = (revision: number) => ({
    userId: ATHLETE, planId: 'block', revision, contentHash: HASH, effectiveFrom: '2027-01-04', activatedAt: ISO,
});
const weekdays = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const planRevision = (revision: number, sessions = 1, restDays = 1) => ({
    schema: 'adaptive-training-recommender/external-plan@6', planId: 'block', revision, title: 'Synthetic block',
    startDate: '2027-01-04', weekCount: 26, notes: 'n'.repeat(2000),
    sessions: Array.from({ length: sessions }, (_, i) => ({
        id: `session-${i}`, title: `Synthetic session ${i}`, priority: 'key',
        placement: { week: (i % 26) + 1, preferredDay: weekdays[i % 6], flexibility: 'preferred', ifMissed: 'carry_forward' },
        definition: { blocks: [{ id: 'main', steps: Array.from({ length: 6 }, (_, s) => ({ id: `s${s}`, notes: 'x'.repeat(200) })) }] },
        ...(i === 0 && revision > 1 ? { replacesSessionId: 'session-0' } : {}),
    })),
    restDays: Array.from({ length: restDays }, (_, i) => ({ id: `rest-${i}`.padEnd(64, 'r'), week: i + 1, day: 'sunday' })),
    intentBlocks: [],
});
const assignments = (count: number) => Array.from({ length: count }, (_, i) => ({ sessionId: `session-${i}`, date: '2027-01-05', status: 'moved', movedFrom: '2027-01-04' }));
const overlay = (revision: number, count = 1, updatedAt = ISO) => ({
    userId: ATHLETE, planId: 'block', revision, assignments: assignments(count), successors: {}, updatedAt,
});
const historyEvent = (revision: number, count = 1, extra: DocumentData = { origin: 'coach', changedBy: COACH }) => ({
    userId: ATHLETE, planId: 'block', revision, changedOn: '2027-01-04', recordedAt: ISO,
    previous: assignments(count), assignments: assignments(count), successors: {}, ...extra,
});
const meta = (revision: number, extra: DocumentData = {}) => ({
    userId: ATHLETE, planId: 'block', revision, placementUpdatedAt: ISO, setBy: { 'session-0': 'coach' }, ...extra,
});
const planRoot = `${root}/external_plans/block`;
const revisionPath = (revision: number) => `${planRoot}/revisions/${revision}`;

/** Every path in the design's coach read list, including nested collections. */
const READABLE = [
    'goals/x', 'fixed_activities/x', 'constraints/x', 'preferences/profile', 'trainingSettings/profile',
    'coaching_settings/profile', 'coach_changes/x',
    'external_plans/block', 'external_plans/block/revisions/1', 'external_plans/block/activations/1',
    'external_plans/block/placement/current', 'external_plans/block/revisions/1/placement/current',
    'external_plans/block/revisions/1/placement_meta/current', 'external_plans/block/revisions/1/placement_history/x',
    'plan_blocks/x', 'intent_blocks/x', 'intent_blocks/x/revisions/1', 'schedule_window_manifests/2027-01-04', 'schedule_windows/x',
    'session_occurrences/x', 'execution_prescriptions/x', 'session_definitions/x', 'session_definitions/x/revisions/1',
    'session_executions/x', 'session_executions/x/entries/e', 'session_executions/x/restEvents/r', 'session_execution_locks/x',
    'strength_sessions/x', 'session_responses/x', 'activities/x', 'performedTrainingOccurrences/x', 'performedOccurrenceSourceLinks/x',
    'daily_subjective_checkins/2027-01-04', 'daily_recovery_snapshots/2027-01-04', 'anthropometry_entries/x', 'nutrition_days/x',
    'flag_evaluations/x', 'measurement_protocols/x/revisions/1', 'assessment_attempts/x', 'assessment_attempts/x/trials/t',
    'metric_observations/x', 'metric_observations/x/revisions/1', 'outcome_evaluations/x', 'outcome_evaluations/x/revisions/1',
    'competition_outcomes/x',
];
/** Owner-only collections a coach must never read. */
const OWNER_ONLY = [
    'connections/garmin', 'garmin_workout_queue/2027-01-04', 'garmin_sync_requests/latest', 'decision_journal/2027-01-04',
    'daily_recommendations/2027-01-04', 'daily_recommendations/2027-01-04/revisions/1', 'daily_recommendations/2027-01-04/decision_contexts/1',
    'intraday_decisions/x', 'daily_ledgers/2027-01-04', 'intraday_bundle_placements/2027-01-04', 'intraday_bundle_placement_audits/x',
    'health_anomaly_assessments/2027-01-04/revisions/1', 'health_anomaly_outcomes/x', 'health_identity_assessments/x',
    'health_identity_review_events/x', 'health_observation_days/x', 'physiological_identity_passports/current',
    'physiological_identity_passport_versions/x', 'training_intent/profile', 'activity_annotations/x', 'activity_annotations/x/laps/0',
    'activity_overrides/x', 'gear/x', 'schedule_overlays/x', 'session_occurrence_windows/x', 'progression_experiment_claim/current',
    'progression_experiment_activations/x', 'session_executions/x/diaryMutations/m',
];
/** Logs and server data: readable, never writable by a coach, even with a valid change record. */
const LOGS = READABLE.filter(path => !/^(goals|preferences|trainingSettings|coaching_settings|coach_changes|external_plans)\//.test(path));

emulatorDescribe('Firestore rules — ADR-0055 coach access', () => {
    beforeAll(async () => {
        env = await initializeTestEnvironment({
            projectId: 'demo-coach-access-rules',
            firestore: { rules: readFileSync('firestore.rules', 'utf8') },
        });
    });
    beforeEach(async () => {
        await seed({ [grantPath(COACH)]: grant(COACH, 'active'), [grantPath(REVOKED)]: grant(REVOKED, 'revoked') });
    });
    afterEach(async () => { await env.clearFirestore(); });
    afterAll(async () => { await env?.cleanup(); });

    describe('reads', () => {
        it.each(READABLE)('%s: owner and active coach only, for get and list', async path => {
            await seed({ [`${root}/${path}`]: { userId: ATHLETE } });
            const parent = `${root}/${path}`.split('/').slice(0, -1).join('/');
            for (const uid of [ATHLETE, COACH]) {
                await assertSucceeds(getDoc(doc(dbOf(uid), `${root}/${path}`)));
                // A literal `/profile` or `/current` match has no collection to list.
                if (!/\/(profile|current)$/.test(path)) await assertSucceeds(getDocs(collection(dbOf(uid), parent)));
            }
            for (const uid of [REVOKED, STRANGER, null]) {
                await assertFails(getDoc(doc(dbOf(uid), `${root}/${path}`)));
                await assertFails(getDocs(collection(dbOf(uid), parent)));
            }
        });

        it.each(OWNER_ONLY)('%s stays owner-only', async path => {
            await seed({ [`${root}/${path}`]: { userId: ATHLETE } });
            await assertSucceeds(getDoc(doc(dbOf(ATHLETE), `${root}/${path}`)));
            const parent = `${root}/${path}`.split('/').slice(0, -1).join('/');
            for (const uid of [COACH, REVOKED, STRANGER, null]) {
                await assertFails(getDoc(doc(dbOf(uid), `${root}/${path}`)));
                await assertFails(getDocs(collection(dbOf(uid), parent)));
            }
        });

        it('a grant on one athlete opens nothing on another', async () => {
            await seed({ 'users/athlete-b/goals/x': { userId: 'athlete-b' } });
            await assertFails(getDoc(doc(dbOf(COACH), 'users/athlete-b/goals/x')));
        });

        it('the coach reads only their own grant, at any status', async () => {
            await assertSucceeds(getDoc(doc(dbOf(COACH), grantPath(COACH))));
            await assertSucceeds(getDoc(doc(dbOf(REVOKED), grantPath(REVOKED))));
            await assertFails(getDoc(doc(dbOf(COACH), grantPath(REVOKED))));
            await assertFails(getDoc(doc(dbOf(null), grantPath(COACH))));
            await assertFails(getDocs(collection(dbOf(COACH), `${root}/coach_grants`)));
            await assertSucceeds(getDocs(collection(dbOf(ATHLETE), `${root}/coach_grants`)));
        });
    });

    /** Each writable collection: its area, the seed it needs, and the write, as coach or owner. */
    const WRITES: { name: string; area: Area; seed?: Record<string, DocumentData>; stage: (b: WriteBatch, db: Firestore, asCoach: boolean) => void }[] = [
        { name: 'goal create', area: 'goals', stage: (b, db) => b.set(doc(db, `${root}/goals/g1`), goal) },
        { name: 'goal update', area: 'goals', seed: { [`${root}/goals/g1`]: goal }, stage: (b, db) => b.update(doc(db, `${root}/goals/g1`), { status: 'archived' }) },
        { name: 'training settings update', area: 'setup', seed: { [`${root}/trainingSettings/profile`]: trainingSettings },
            stage: (b, db) => b.update(doc(db, `${root}/trainingSettings/profile`), { equipment: { ...equipment, free_weights: true }, updatedAt: ISO }) },
        { name: 'preferences setup', area: 'setup', seed: { [`${root}/preferences/profile`]: preferences },
            stage: (b, db) => b.update(doc(db, `${root}/preferences/profile`), { defaultWeekdayTimeMin: 50 }) },
        { name: 'preferences maxes', area: 'maxes', seed: { [`${root}/preferences/profile`]: preferences },
            stage: (b, db) => b.update(doc(db, `${root}/preferences/profile`), { performanceProfile: { estimated1RmKg: { squat: 100 } } }) },
        { name: 'coaching settings create', area: 'schedule', stage: (b, db) => b.set(doc(db, `${root}/coaching_settings/profile`), settings()) },
        { name: 'coaching settings update', area: 'schedule',
            seed: { [`${root}/coaching_settings/profile`]: { ...settings(), createdAt: Timestamp.now(), updatedAt: Timestamp.now() } },
            stage: (b, db) => b.update(doc(db, `${root}/coaching_settings/profile`), { autoShiftEnabled: false, updatedAt: serverTimestamp() }) },
        { name: 'plan header, revision and activation', area: 'plan', stage: (b, db) => {
            b.set(doc(db, planRoot), header(1));
            b.set(doc(db, revisionPath(1)), planRevision(1));
            b.set(doc(db, `${planRoot}/activations/1`), activation(1));
        } },
        { name: 'placement, history and metadata', area: 'schedule', seed: { [revisionPath(1)]: planRevision(1) }, stage: (b, db, asCoach) => {
            b.set(doc(db, `${revisionPath(1)}/placement/current`), overlay(1));
            b.set(doc(db, `${revisionPath(1)}/placement_history/e1`), historyEvent(1, 1, asCoach ? { origin: 'coach', changedBy: COACH } : { origin: 'athlete', changedBy: ATHLETE }));
            b.set(doc(db, `${revisionPath(1)}/placement_meta/current`), meta(1));
        } },
    ];

    describe('writes', () => {
        describe.each(WRITES)('$name', ({ area, seed: documents, stage }) => {
            beforeEach(async () => { if (documents) await seed(documents); });

            it('owner needs no record; an active coach needs a new one', async () => {
                const ownerDb = dbOf(ATHLETE);
                const batch = writeBatch(ownerDb);
                stage(batch, ownerDb, false);
                await assertSucceeds(batch.commit());
                await env.clearFirestore();
                await seed({ [grantPath(COACH)]: grant(COACH, 'active'), ...documents });
                await assertSucceeds(coachCommit(area, 'change-1', (b, db) => stage(b, db, true)));
            });

            it('denies a coach write without a record, or with one for the wrong area', async () => {
                const coachDb = dbOf(COACH);
                const batch = writeBatch(coachDb);
                stage(batch, coachDb, true);
                await assertFails(batch.commit());
                const wrong: Area = area === 'goals' ? 'plan' : 'goals';
                await assertFails(coachCommit(wrong, 'change-1', (b, db) => stage(b, db, true)));
            });

            it('denies a revoked coach, another user and a signed-out client', async () => {
                await assertFails(coachCommit(area, 'change-1', (b, db) => stage(b, db, true), REVOKED));
                for (const uid of [REVOKED, STRANGER, null]) {
                    const db = dbOf(uid);
                    const batch = writeBatch(db);
                    stage(batch, db, true);
                    await assertFails(batch.commit());
                }
            });
        });

        it('denies reusing an old record, including alternating between two', async () => {
            await assertSucceeds(coachCommit('goals', 'one', (b, db) => b.set(doc(db, `${root}/goals/g1`), goal)));
            await assertSucceeds(coachCommit('goals', 'two', (b, db) => b.update(doc(db, `${root}/goals/g1`), { title: 'Second' })));
            const db = dbOf(COACH);
            await assertFails(updateDoc(doc(db, `${root}/goals/g1`), { title: 'Current record' }));
            for (const old of ['one', 'two']) {
                const batch = writeBatch(db);
                batch.update(doc(db, grantPath(COACH)), { lastChangeId: old });
                batch.update(doc(db, `${root}/goals/g1`), { title: `Reused ${old}` });
                await assertFails(batch.commit());
            }
            // The pointer itself cannot be moved back either.
            await assertFails(updateDoc(doc(db, grantPath(COACH)), { lastChangeId: 'one' }));
        });

        it("denies another coach's record and a forged author", async () => {
            const other = 'coach-other';
            await seed({ [grantPath(other)]: grant(other, 'active'), [`${root}/coach_changes/theirs`]: { ...change('goals', other), createdAt: Timestamp.now() } });
            const db = dbOf(COACH);
            const batch = writeBatch(db);
            batch.update(doc(db, grantPath(COACH)), { lastChangeId: 'theirs' });
            batch.set(doc(db, `${root}/goals/g1`), goal);
            await assertFails(batch.commit());
            const forged = writeBatch(db);
            forged.set(doc(db, `${root}/coach_changes/forged`), change('goals', other));
            forged.update(doc(db, grantPath(COACH)), { lastChangeId: 'forged' });
            forged.set(doc(db, `${root}/goals/g1`), goal);
            await assertFails(forged.commit());
        });

        it('denies a record the grant does not point to, and editing or deleting any record', async () => {
            const db = dbOf(COACH);
            await assertFails(setDoc(doc(db, `${root}/coach_changes/loose`), change('goals')));
            await assertSucceeds(coachCommit('goals', 'one', (b, d) => b.set(doc(d, `${root}/goals/g1`), goal)));
            for (const uid of [COACH, ATHLETE]) {
                await assertFails(updateDoc(doc(dbOf(uid), `${root}/coach_changes/one`), { summary: 'Edited' }));
                await assertFails(deleteDoc(doc(dbOf(uid), `${root}/coach_changes/one`)));
            }
        });

        it('bounds the record and its timestamp', async () => {
            const bad: DocumentData[] = [
                { summary: '' }, { summary: 'x'.repeat(201) }, { createdAt: Timestamp.fromMillis(0) }, { extra: true }, { area: 'logs' }, { userId: STRANGER },
            ];
            for (const extra of bad) {
                const db = dbOf(COACH);
                const batch = writeBatch(db);
                batch.set(doc(db, `${root}/coach_changes/bad`), { ...change('goals'), ...extra });
                batch.update(doc(db, grantPath(COACH)), { lastChangeId: 'bad' });
                await assertFails(batch.commit());
            }
        });

        it('denies every coach delete, even with a valid record', async () => {
            await seed(Object.fromEntries(READABLE.map(path => [`${root}/${path}`, { userId: ATHLETE, state: 'in_progress' }])));
            let index = 0;
            for (const path of [...READABLE, `coach_grants/${COACH}`]) {
                await assertFails(deleteDoc(doc(dbOf(COACH), `${root}/${path}`)));
                for (const area of ['goals', 'setup', 'schedule'] as const) {
                    if (path.startsWith('coach_')) continue;
                    index += 1;
                    await assertFails(coachCommit(area, `delete-${index}`, (b, db) => b.delete(doc(db, `${root}/${path}`))));
                }
            }
        }, 60_000);

        it('denies every coach write to a log or to server data, even with a valid record', async () => {
            await seed(Object.fromEntries(LOGS.map(path => [`${root}/${path}`, { userId: ATHLETE }])));
            for (const [index, path] of LOGS.entries()) {
                await assertFails(coachCommit('plan', `update-${index}`, (b, db) => b.update(doc(db, `${root}/${path}`), { touched: true })));
                await assertFails(coachCommit('plan', `create-${index}`, (b, db) => b.set(doc(db, `${root}/${path}-new`), { userId: ATHLETE })));
            }
        }, 60_000);

        it('limits preferences to the four agreed keys', async () => {
            await seed({ [`${root}/preferences/profile`]: preferences });
            const path = `${root}/preferences/profile`;
            for (const [index, extra] of [{ engineRecommendationsEnabled: true }, { conservativeBias: true }, { userId: COACH }, { createdAt: 'x' }].entries()) {
                await assertFails(coachCommit('setup', `p-${index}`, (b, db) => b.update(doc(db, path), { defaultWeekdayTimeMin: 50, ...extra })));
            }
            await assertSucceeds(updateDoc(doc(dbOf(ATHLETE), path), { engineRecommendationsEnabled: true }));
        });

        it('a coach cannot create preferences or training settings, or touch their other fields', async () => {
            await assertFails(coachCommit('setup', 'c1', (b, db) => b.set(doc(db, `${root}/preferences/profile`), preferences)));
            await assertFails(coachCommit('setup', 'c2', (b, db) => b.set(doc(db, `${root}/trainingSettings/profile`), trainingSettings)));
            await seed({ [`${root}/trainingSettings/profile`]: trainingSettings });
            await assertFails(coachCommit('setup', 'c3', (b, db) => b.update(doc(db, `${root}/trainingSettings/profile`), { recoveryBootstrapDate: '2027-01-01' })));
        });

        it('a coach cannot store training settings the app could not read', async () => {
            await seed({ [`${root}/trainingSettings/profile`]: trainingSettings });
            const save = (id: string, update: DocumentData) => coachCommit('setup', id, (b, db) => b.update(doc(db, `${root}/trainingSettings/profile`), update));
            for (const [index, update] of [{ equipment: 'none' }, { equipment: {} }, { equipment: { ...equipment, treadmill: 'yes' } }, { guardrails: { avoid_high_impact: true } },
                { defaults: { ...defaults, environment: 'moon' } }, { defaults: { environment: 'either' } }].entries()) {
                await assertFails(save(`t-${index}`, update));
            }
            await assertSucceeds(save('ok', { equipment: { ...equipment, swim_access: true }, guardrails: { ...guardrails, avoid_high_impact: true }, defaults: { ...defaults, environment: 'indoor' } }));
        });

        it('a coach cannot store performance values the athlete could not show or save', async () => {
            await seed({ [`${root}/preferences/profile`]: { ...preferences, performanceProfile: { ftpWatts: 200, strength: { level: 1 } } } });
            const kept = { ftpWatts: 200, strength: { level: 1 } };
            const save = (id: string, update: DocumentData) => coachCommit('maxes', id, (b, db) => b.update(doc(db, `${root}/preferences/profile`), update));
            const profiles: unknown[] = ['junk', { ...kept, weightMeasuredAt: 5 }, { ...kept, weightKg: 'heavy' }, { ...kept, targetSources: { bogus: 'x' } },
                { ...kept, targetSources: { weightKg: 'x' } }, { ...kept, estimated1RmKg: 5 }, { ...kept, estimated1RmSources: [] }, { ...kept, strength: 'x' },
                { ...kept, strength: { level: 1, estimated1RmKg: 'x' } }, { ...kept, strength: { level: 2 } }, { ...kept, ftpWatts: 300 }, { ...kept, garmin: {} }, {}];
            for (const [index, performanceProfile] of profiles.entries()) await assertFails(save(`v-${index}`, { performanceProfile }));
            await assertFails(save('v-time', { defaultWeekdayTimeMin: 'long' }));
            await assertSucceeds(save('ok', { performanceProfile: { ...kept, weightKg: 80.5, weightMeasuredAt: ISO, targetSources: { weightKg: 'coach' },
                estimated1RmKg: { squat: 100 }, estimated1RmSources: { squat: { source: 'coach', computedAt: ISO } }, strength: { level: 1, estimated1RmKg: { squat: 100 } } } }));
        });

        it('a coach cannot publish a plan header without its content, far ahead in number, or dated in the future', async () => {
            const publish = (id: string, revision: number, options: { importedAt?: string; without?: 'revision' | 'activation' } = {}) => coachCommit('plan', id, (b, db) => {
                const importedAt = options.importedAt ?? ISO;
                b.set(doc(db, planRoot), { ...header(revision), importedAt });
                if (options.without !== 'revision') b.set(doc(db, revisionPath(revision)), { ...planRevision(1), revision });
                if (!options.without) b.set(doc(db, `${planRoot}/activations/${revision}`), { ...activation(revision), activatedAt: importedAt });
            });
            await assertFails(publish('p1', 1, { without: 'revision' }));
            await assertFails(publish('p2', 1, { without: 'activation' }));
            await assertFails(publish('p3', 101));
            for (const [index, importedAt] of ['9999-01-01T00:00:00.000Z', 'z', new Date(Date.now() + 3 * 86_400_000).toISOString()].entries()) {
                await assertFails(publish(`p4-${index}`, 1, { importedAt }));
            }
            await assertSucceeds(publish('p5', 1, { importedAt: new Date().toISOString() }));
            await assertFails(publish('p6', 102));
            await assertSucceeds(publish('p7', 3));
        });

        it('a coach cannot move sessions without saying so, or pose as the automatic shift', async () => {
            await seed({ [revisionPath(1)]: planRevision(1) });
            const move = (id: string, metadata?: DocumentData) => coachCommit('schedule', id, (b, db) => {
                b.set(doc(db, `${revisionPath(1)}/placement/current`), overlay(1));
                if (metadata) b.set(doc(db, `${revisionPath(1)}/placement_meta/current`), meta(1, metadata));
            });
            await assertFails(move('m1'));
            await assertFails(move('m2', { autoShift: { missedSince: '2027-01-04', shiftedOn: '2027-01-05', eventId: 'e1' } }));
            await assertFails(move('m2b', { setBy: {} }));
            await assertSucceeds(move('m3', {}));
            await assertFails(coachCommit('schedule', 'm3b', (b, db) => b.set(doc(db, `${revisionPath(1)}/placement_meta/current`), meta(1, { setBy: {} }))));
            // The same time stamp would hide the change from a screen that is already open.
            await assertFails(coachCommit('schedule', 'm4', (b, db) => b.set(doc(db, `${revisionPath(1)}/placement/current`), overlay(1, 2))));
        });

        it('coach history must say coach; an athlete can never claim to be one', async () => {
            await seed({ [revisionPath(1)]: planRevision(1) });
            const path = `${revisionPath(1)}/placement_history/e1`;
            for (const [index, extra] of [{}, { origin: 'athlete', changedBy: COACH }, { origin: 'auto_shift', changedBy: COACH }, { origin: 'coach', changedBy: ATHLETE }, { origin: 'coach' }].entries()) {
                await assertFails(coachCommit('schedule', `h-${index}`, (b, db) => b.set(doc(db, path), historyEvent(1, 1, extra))));
            }
            for (const extra of [{ origin: 'coach', changedBy: ATHLETE }, { origin: 'auto_shift', changedBy: COACH }, { origin: 'other' }]) {
                await assertFails(setDoc(doc(dbOf(ATHLETE), path), historyEvent(1, 1, extra)));
            }
            await assertSucceeds(setDoc(doc(dbOf(ATHLETE), path), historyEvent(1, 1, { origin: 'auto_shift', changedBy: ATHLETE })));
            await assertSucceeds(setDoc(doc(dbOf(ATHLETE), `${revisionPath(1)}/placement_history/legacy`), historyEvent(1, 1, {})));
        });

        it('placement metadata must describe the stored overlay and stay bounded', async () => {
            await seed({ [revisionPath(1)]: planRevision(1), [`${revisionPath(1)}/placement/current`]: overlay(1) });
            const ref = doc(dbOf(ATHLETE), `${revisionPath(1)}/placement_meta/current`);
            const shift = { missedSince: '2027-01-04', shiftedOn: '2027-01-05', eventId: 'e1' };
            await assertSucceeds(setDoc(ref, meta(1, { autoShift: shift })));
            const tooMany = Object.fromEntries(Array.from({ length: 121 }, (_, i) => [`s${i}`, 'coach']));
            for (const extra of [{ placementUpdatedAt: '2027-01-04T09:00:00.000Z' }, { setBy: tooMany }, { setBy: { a: 'athlete' } }, { revision: 2 }, { planId: 'x' },
                { extra: 1 }, { autoShift: { ...shift, extra: 1 } }, { autoShift: { ...shift, missedSince: 'soon' } }]) {
                await assertFails(setDoc(ref, meta(1, extra)));
            }
            await assertFails(deleteDoc(ref));
        });

        it('bounds coaching settings', async () => {
            const ref = doc(dbOf(ATHLETE), `${root}/coaching_settings/profile`);
            for (const extra of [{ trainingDays: [] }, { trainingDays: ['someday'] }, { autoShiftEnabled: 'yes' }, { updatedAt: Timestamp.fromMillis(0) }, { extra: 1 }]) {
                await assertFails(setDoc(ref, { ...settings(), ...extra }));
            }
            await assertSucceeds(setDoc(ref, settings()));
            await assertFails(deleteDoc(ref));
        });
    });

    describe('invites and grants', () => {
        const acceptedGrant = (extra: DocumentData = {}) => ({ ...grant(COACH, 'active'), inviteCode: CODE, grantedAt: serverTimestamp(), ...extra });
        const accept = (uid = ATHLETE, extra: { grant?: DocumentData; invite?: DocumentData; code?: string; coach?: string } = {}): Promise<void> => {
            const db = dbOf(uid);
            const batch = writeBatch(db);
            const code = extra.code ?? CODE;
            batch.set(doc(db, `users/${uid}/coach_grants/${extra.coach ?? COACH}`), acceptedGrant({ userId: uid, inviteCode: code, ...extra.grant }));
            batch.update(doc(db, `coach_invites/${code}`), { status: 'accepted', acceptedBy: uid, athleteName: 'Athlete A', ...extra.invite });
            return batch.commit();
        };
        beforeEach(async () => {
            await env.clearFirestore();
            await seed({ [`coach_invites/${CODE}`]: invite() });
        });

        it('accepts once; the first coach write then works', async () => {
            await assertSucceeds(accept());
            await assertSucceeds(coachCommit('goals', 'first', (b, db) => b.set(doc(db, `${root}/goals/g1`), goal)));
            await assertFails(accept(STRANGER));
            await assertFails(accept());
        });

        it('rejects an expired, used, cancelled, own or missing invite', async () => {
            for (const extra of [{ expiresAt: Timestamp.fromMillis(Date.now() - 1000) }, { status: 'accepted', acceptedBy: STRANGER }, { status: 'cancelled' }]) {
                await seed({ [`coach_invites/${CODE}`]: invite(extra) });
                await assertFails(accept());
            }
            await seed({ [`coach_invites/${CODE}`]: invite() });
            await assertFails(accept(COACH));
            await assertFails(accept(ATHLETE, { code: 'd'.repeat(32) }));
        });

        it('rejects half of an acceptance, an altered grant, or a different coach', async () => {
            const db = dbOf(ATHLETE);
            await assertFails(setDoc(doc(db, grantPath(COACH)), acceptedGrant()));
            await assertFails(updateDoc(doc(db, `coach_invites/${CODE}`), { status: 'accepted', acceptedBy: ATHLETE, athleteName: 'Athlete A' }));
            for (const extra of [{ coachName: 'Someone else' }, { consentVersion: 2 }, { grantedAt: Timestamp.fromMillis(0) }, { lastChangeId: 'x' }, { extra: 1 }, { status: 'revoked' }]) {
                await assertFails(accept(ATHLETE, { grant: extra }));
            }
            await assertFails(accept(ATHLETE, { coach: STRANGER, grant: { coachUid: STRANGER } }));
            await assertFails(accept(ATHLETE, { invite: { acceptedBy: STRANGER } }));
            await assertFails(accept(ATHLETE, { invite: { athleteName: '' } }));
            await assertFails(accept(ATHLETE, { invite: { coachName: 'Edited' } }));
        });

        it('a coach can never open or reopen a grant', async () => {
            await assertFails(setDoc(doc(dbOf(COACH), grantPath(COACH)), acceptedGrant()));
            await seed({ [grantPath(COACH)]: grant(COACH, 'revoked') });
            await assertFails(updateDoc(doc(dbOf(COACH), grantPath(COACH)), { status: 'active', revokedAt: null }));
            await assertFails(updateDoc(doc(dbOf(COACH), grantPath(COACH)), { lastChangeId: 'x' }));
        });

        it('removal by either side stops reads and writes at once; only a new invite restores it', async () => {
            await assertSucceeds(accept());
            await assertSucceeds(coachCommit('goals', 'kept-id', (b, db) => b.set(doc(db, `${root}/goals/g1`), goal)));
            await assertFails(updateDoc(doc(dbOf(ATHLETE), grantPath(COACH)), { status: 'revoked', revokedAt: Timestamp.fromMillis(0) }));
            await assertSucceeds(updateDoc(doc(dbOf(ATHLETE), grantPath(COACH)), { status: 'revoked', revokedAt: serverTimestamp() }));
            await assertFails(getDoc(doc(dbOf(COACH), `${root}/goals/g1`)));
            await assertFails(coachCommit('goals', 'after', (b, db) => b.update(doc(db, `${root}/goals/g1`), { title: 'Late' })));
            await assertFails(accept(ATHLETE, { grant: { lastChangeId: 'kept-id' } }));
            await assertFails(updateDoc(doc(dbOf(ATHLETE), grantPath(COACH)), { status: 'active', revokedAt: null }));

            await seed({ [`coach_invites/${OLD_CODE}`]: invite() });
            // The stored pointer must be kept, so a used record can never look new.
            await assertFails(accept(ATHLETE, { code: OLD_CODE }));
            await assertSucceeds(accept(ATHLETE, { code: OLD_CODE, grant: { lastChangeId: 'kept-id' } }));
            await assertSucceeds(coachCommit('goals', 'again', (b, db) => b.update(doc(db, `${root}/goals/g1`), { title: 'Back' })));
            await assertSucceeds(updateDoc(doc(dbOf(COACH), grantPath(COACH)), { status: 'revoked', revokedAt: serverTimestamp() }));
            await assertFails(getDoc(doc(dbOf(COACH), `${root}/goals/g1`)));
        });

        it('bounds invite creation and lets only the coach cancel or list', async () => {
            const db = dbOf(COACH);
            const create = (code: string, extra: DocumentData = {}) => setDoc(doc(db, `coach_invites/${code}`), { ...invite(), createdAt: serverTimestamp(), ...extra });
            await assertSucceeds(create('1'.repeat(32)));
            for (const extra of [{ coachUid: STRANGER }, { coachName: '' }, { coachName: 'x'.repeat(81) }, { status: 'accepted' }, { acceptedBy: ATHLETE },
                { expiresAt: Timestamp.fromMillis(Date.now() + 8 * 86_400_000) }, { expiresAt: Timestamp.fromMillis(Date.now() - 1) }, { createdAt: Timestamp.fromMillis(0) }, { extra: 1 }]) {
                await assertFails(create('2'.repeat(32), extra));
            }
            await assertFails(create('short'));
            await assertFails(getDocs(query(collection(dbOf(STRANGER), 'coach_invites'), where('coachUid', '==', COACH))));
            await assertFails(getDocs(collection(db, 'coach_invites')));
            const own = await assertSucceeds(getDocs(query(collection(db, 'coach_invites'), where('coachUid', '==', COACH))));
            expect(own.size).toBe(2);
            await assertSucceeds(getDoc(doc(dbOf(STRANGER), `coach_invites/${CODE}`)));
            await assertSucceeds(getDoc(doc(dbOf(STRANGER), `coach_invites/${'9'.repeat(32)}`)));
            await seed({ [`coach_invites/${'8'.repeat(32)}`]: invite({ status: 'accepted', acceptedBy: ATHLETE, athleteName: 'Athlete Example' }) });
            await assertFails(getDoc(doc(dbOf(STRANGER), `coach_invites/${'8'.repeat(32)}`)));
            for (const uid of [COACH, ATHLETE]) await assertSucceeds(getDoc(doc(dbOf(uid), `coach_invites/${'8'.repeat(32)}`)));
            await assertFails(getDoc(doc(dbOf(null), `coach_invites/${CODE}`)));
            await assertFails(updateDoc(doc(dbOf(STRANGER), `coach_invites/${CODE}`), { status: 'cancelled' }));
            await assertFails(updateDoc(doc(db, `coach_invites/${CODE}`), { status: 'cancelled', coachName: 'New' }));
            await assertSucceeds(updateDoc(doc(db, `coach_invites/${CODE}`), { status: 'cancelled' }));
            await assertFails(updateDoc(doc(db, `coach_invites/${CODE}`), { status: 'open' }));
            await assertFails(deleteDoc(doc(db, `coach_invites/${CODE}`)));
        });
    });

    it('allows the largest plan import by a coach: 120 sessions, 26 rest days and a declared replacement', async () => {
        await seed({
            [planRoot]: header(1), [revisionPath(1)]: planRevision(1, 120, 26), [`${planRoot}/activations/1`]: activation(1),
            [`${revisionPath(1)}/placement/current`]: overlay(1, 120), [`${revisionPath(1)}/placement_meta/current`]: meta(1),
        });
        const later = '2026-12-02T08:00:00.000Z';
        await assertSucceeds(coachCommit('plan', 'largest', (b, db) => {
            b.set(doc(db, `${revisionPath(1)}/placement/current`), {
                ...overlay(1, 120, later), successors: { 'session-0': { revision: 2, sessionId: 'session-0' } },
            });
            b.set(doc(db, `${revisionPath(1)}/placement_history/e1`), historyEvent(1, 120));
            b.set(doc(db, `${revisionPath(1)}/placement_meta/current`), meta(1, { placementUpdatedAt: later,
                setBy: Object.fromEntries(Array.from({ length: 120 }, (_, i) => [`session-${i}`, 'coach'])) }));
            b.set(doc(db, revisionPath(2)), planRevision(2, 120, 26));
            b.set(doc(db, `${planRoot}/activations/2`), activation(2));
            b.set(doc(db, planRoot), header(2));
        }));
    });
});

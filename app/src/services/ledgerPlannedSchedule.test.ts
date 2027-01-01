import { beforeEach, describe, expect, it, vi } from 'vitest';
import { computeContentHash } from '../engine/externalPlanHash';
const reads = vi.hoisted(() => ({ ids: vi.fn(), header: vi.fn(), activations: vi.fn(), revision: vi.fn(), placement: vi.fn(), meta: vi.fn(), fixed: vi.fn() }));
vi.mock('./externalPlanService', async () => ({
    computeContentHash: (await import('../engine/externalPlanHash')).computeContentHash,
    externalPlanService: {
        listPlanIds: reads.ids, getHeaderState: reads.header, getActivationState: reads.activations,
        getRevisionState: reads.revision, getPlacementState: reads.placement, getPlacementMeta: reads.meta,
    },
}));
vi.mock('./fixedActivityService', () => ({ fixedActivityService: { getActivitiesInRangeState: reads.fixed } }));
import { readPlannedSchedule } from './ledgerPlannedSchedule';

const AS_OF = '2026-11-20';
const EXPORTED_AT = '2026-11-20T06:00:00Z';
const available = <T,>(data: T) => ({ status: 'AVAILABLE' as const, data, revision: null });
const squat = { schemaVersion: 2, id: 'd', revision: 1, title: 'Lift', intent: 'training', summary: 'Heavy squat day', blocks: [
    { id: 'w', role: 'warmup', executionMode: 'sequential', steps: [
        { id: 'bike', kind: 'exercise', title: 'Bike', dose: { kind: 'duration', seconds: 300 } }] },
    { id: 'm', role: 'main', executionMode: 'sequential', steps: [
        { id: 'squat', kind: 'exercise', title: 'Back Squat', dose: { kind: 'repetition', sets: 4, reps: 5 },
            load: { kind: 'mass', kg: 117.5 }, effort: { rpe: 7 }, rest: 180, notes: 'Brace', stopConditions: ['Knee pain'] },
        { id: 'curl', kind: 'exercise', title: 'Curl', optional: true, dose: { kind: 'repetition', sets: 2, reps: 10 } }] },
] };
const session = (id: string, week: number, preferredDay: string) => ({ id, title: `Session ${id}`, priority: 'key',
    placement: { week, preferredDay, flexibility: 'fixed', ifMissed: 'drop' },
    gating: { modality: 'strength', intensity: 'moderate', durationMin: 30, durationMax: 60 },
    definition: squat, scaling: { fallback: 'Easy spin' } });
const basePlan = { schema: 'adaptive-training-recommender/external-plan@6', planId: 'plan-1', revision: 1, title: 'Block',
    startDate: '2026-11-16', weekCount: 4, restDays: [{ id: 'rest-1', week: 1, day: 'saturday' }],
    sessions: [session('s-today', 1, 'friday'), session('s-next', 2, 'tuesday'), session('s-late', 3, 'thursday')] };

async function seedPlans(plans: { plan: typeof basePlan; importedAt: string }[]) {
    const byId = new Map(plans.map(item => [item.plan.planId, item]));
    reads.ids.mockResolvedValue(available([...byId.keys()]));
    const hashes = new Map(await Promise.all(plans.map(async item => [item.plan.planId, await computeContentHash(item.plan as never)] as const)));
    reads.header.mockImplementation(async (_user: string, planId: string) => available({
        userId: 'owner', planId, revision: 1, title: 'Block', startDate: byId.get(planId)!.plan.startDate,
        weekCount: byId.get(planId)!.plan.weekCount, contentHash: hashes.get(planId), importedAt: byId.get(planId)!.importedAt }));
    reads.revision.mockImplementation(async (_user: string, planId: string) => available(byId.get(planId)!.plan));
}
const read = (purpose: 'morning' | 'planning' | 'diagnostic' = 'planning', exportedAt = EXPORTED_AT) =>
    readPlannedSchedule('owner', AS_OF, purpose, exportedAt);

describe('readPlannedSchedule', () => {
    beforeEach(async () => {
        vi.resetAllMocks();
        reads.activations.mockResolvedValue(available([]));
        reads.placement.mockResolvedValue({ status: 'MISSING' });
        reads.meta.mockResolvedValue(null);
        reads.fixed.mockResolvedValue(available([]));
        await seedPlans([{ plan: basePlan, importedAt: '2026-11-10T08:00:00Z' }]);
    });

    it('exports every untouched session in the window, today included, with loads', async () => {
        const result = await read();
        expect(result.state).toBe('measured');
        expect(result.data.map(row => [row.kind, row.date, row.kind === 'session' ? row.sessionId : null])).toEqual([
            ['session', '2026-11-20', 's-today'], ['rest', '2026-11-21', null],
            ['session', '2026-11-24', 's-next'], ['session', '2026-12-03', 's-late'],
        ]);
        expect(result.data[0]).toMatchObject({ planId: 'plan-1', revision: 1, status: 'planned', changedByAthlete: false,
            title: 'Session s-today', priority: 'key', modality: 'strength', intensity: 'moderate', durationMin: 30,
            durationMax: 60, summary: 'Heavy squat day', fallback: 'Easy spin' });
        expect(result.data[0]).toMatchObject({ prescription: [
            'Bike: 1×300 s (warm-up)',
            'Back Squat: 4×5 @ 117.5 kg, RPE 7, rest 180 s; note: Brace; stop if: Knee pain',
            'Curl: 2×10 (optional)',
        ] });
        expect(reads.fixed).toHaveBeenCalledWith('owner', AS_OF, '2026-12-04');
    });

    const linesFor = async (session: Record<string, unknown>) => {
        await seedPlans([{ plan: { ...basePlan, restDays: [], sessions: [session as never] }, importedAt: '2026-11-10T08:00:00Z' }]);
        const [row] = (await read()).data;
        return row.kind === 'session' ? row.prescription : undefined;
    };
    const flat = (steps: unknown[]) => ({
        ...Object.fromEntries(Object.entries(session('v1', 1, 'friday')).filter(([key]) => key !== 'definition')),
        prescription: { summary: 'Ride', steps },
    });
    const defined = (steps: unknown[], rounds?: number) => ({ ...session('d', 1, 'friday'), definition: { ...squat, blocks: [
        { id: 'm', role: 'main', executionMode: 'sequential', ...(rounds ? { rounds } : {}), steps }] } });
    const exercise = (extra: Record<string, unknown>) => ({ id: 'a', kind: 'exercise', title: 'Lift', ...extra });

    it('formats external-plan@1 steps from their own authored fields', async () => {
        expect(await linesFor(flat([
            { name: 'Intervals', durationMin: 12, repeat: 3, recoveryMin: 6 },
            { name: 'Sprints', durationSec: 30, repeat: 10, sets: 3, notes: 'Seated' },
            { name: 'Deadlift', sets: 4, target: '5 @ 100 kg' },
            { name: 'Carry', target: 'heavy' },
            { name: 'Mobility' },
        ]))).toEqual([
            'Intervals: 12 min · × 3 · 6 min recovery',
            'Sprints: 30 s · 3 sets · × 10; note: Seated',
            'Deadlift: 4 sets; target: 5 @ 100 kg',
            'Carry: target: heavy',
            'Mobility: dose not specified',
        ]);
    });

    it('prints checkoff rounds and says when no dose was authored', async () => {
        expect(await linesFor(defined([
            exercise({ id: 'a', dose: { kind: 'checkoff', rounds: 3 } }),
            exercise({ id: 'b', dose: { kind: 'checkoff' } }),
            exercise({ id: 'c' }),
        ]))).toEqual(['Lift: 3 rounds', 'Lift: checkoff', 'Lift: dose not specified']);
    });

    it('labels accepted but malformed values instead of failing or printing undefined', async () => {
        const dose = { kind: 'repetition', sets: 3, reps: 5 };
        const lines = await linesFor(defined([
            exercise({ id: 'a', dose, tempo: 3010, rest: null }),
            exercise({ id: 'b', dose, rest: '90 s', effort: { rpe: '7-8' } }),
            exercise({ id: 'c', dose, effort: { rpe: null }, load: { kind: 'percent_one_rm' } }),
            exercise({ id: 'd', dose, effort: 'RPE 8' }),
            exercise({ id: 'e', dose, effort: null }),
        ]));
        expect(lines).toEqual([
            'Lift: 3×5, rest not readable, tempo not readable',
            'Lift: 3×5, RPE not readable, rest not readable',
            'Lift: 3×5 @ load not readable, RPE not readable',
            'Lift: 3×5, effort not readable',
            'Lift: 3×5, effort not readable',
        ]);
    });

    it('keeps legacy effort, laterality and the referenced step of a relative load', async () => {
        const dose = { kind: 'repetition', sets: 3, reps: 5 };
        expect(await linesFor(defined([
            exercise({ id: 'top', title: 'Top set', dose, effort: { kind: 'rpe', target: 8 }, laterality: 'per_side' }),
            exercise({ id: 'back', dose, effort: { kind: 'rir', target: { min: 2, max: 3 } }, laterality: 'alternating',
                load: { kind: 'relative_step', stepId: 'top', percent: 90 } }),
        ]))).toEqual(['Top set: 3×5 per side, RPE 8', 'Lift: 3×5 alternating @ 90% of Top set, RIR 2–3']);
    });

    it('labels values outside what the field can mean', async () => {
        const dose = { kind: 'repetition', sets: 3, reps: 5 };
        expect(await linesFor(defined([
            exercise({ id: 'a', dose, rest: -120, effort: { rpe: 99 } }),
            exercise({ id: 'b', dose, rest: { min: 180, max: 60 }, effort: { rir: -1 } }),
            exercise({ id: 'c', dose, rest: 0, effort: { rir: 0 } }),
        ]))).toEqual([
            'Lift: 3×5, RPE not readable, rest not readable',
            'Lift: 3×5, RIR not readable, rest not readable',
            'Lift: 3×5, RIR 0, rest 0 s',
        ]);
    });

    it('lets block rounds set the number of sets, as the runner does', async () => {
        expect(await linesFor(defined([
            exercise({ id: 'a', dose: { kind: 'repetition', sets: 1, reps: 5 } }),
            exercise({ id: 'b', dose: { kind: 'checkoff', rounds: 2 } }),
        ], 4))).toEqual(['Lift: 4×5, 4 block rounds', 'Lift: checkoff, 4 block rounds']);
    });

    it('keeps the notes of steps that are not exercises, in order', async () => {
        const dose = { kind: 'repetition', sets: 3, reps: 5 };
        expect(await linesFor(defined([
            exercise({ id: 'a', dose }),
            { id: 'r', kind: 'rest', title: 'Long rest', notes: 'Walk, do not sit' },
            { id: 't', kind: 'transition', title: 'Move' },
            exercise({ id: 'b', dose }),
        ]))).toEqual(['Lift: 3×5', 'Long rest (rest step); note: Walk, do not sit', 'Lift: 3×5']);
    });

    it('degrades only the unreadable session', async () => {
        await seedPlans([{ plan: { ...basePlan, restDays: [], sessions: [
            { ...session('bad', 1, 'friday'), definition: { ...squat, blocks: null } } as never, session('ok', 2, 'friday')] },
            importedAt: '2026-11-10T08:00:00Z' }]);
        const result = await read();
        expect(result.state).toBe('measured');
        expect(result.data.map(row => (row.kind === 'session' ? row.prescription === null : null))).toEqual([true, false]);
    });

    it('does not count an import-written supersession as a change by the athlete', async () => {
        reads.placement.mockResolvedValue(available({ planId: 'plan-1', revision: 1, assignments: [
            { sessionId: 's-today', date: '2026-11-20', status: 'superseded' }] }));
        expect((await read()).data[0]).toMatchObject({ status: 'superseded', changedByAthlete: false });
    });

    it('stops at the purpose bound', async () => {
        expect((await read('morning')).data.map(row => row.date)).toEqual(['2026-11-20', '2026-11-21', '2026-11-24']);
        expect((await read('diagnostic')).data.map(row => row.date)).toEqual(['2026-11-20']);
    });

    it('lists moved and dropped sessions once, marked as changed by the athlete', async () => {
        reads.placement.mockResolvedValue(available({ planId: 'plan-1', revision: 1, assignments: [
            { sessionId: 's-today', date: '2026-11-22', status: 'moved' },
            { sessionId: 's-next', date: '2026-11-24', status: 'dropped' },
        ] }));
        const rows = (await read()).data.flatMap(row => (row.kind === 'session' ? [row] : []));
        expect(rows.map(row => [row.sessionId, row.date, row.status, row.changedByAthlete])).toEqual([
            ['s-today', '2026-11-22', 'moved', true], ['s-next', '2026-11-24', 'dropped', true],
            ['s-late', '2026-12-03', 'planned', false],
        ]);
    });

    it('does not count dates set by a coach or the automatic shift as the athlete’s own change (ADR-0055)', async () => {
        reads.placement.mockResolvedValue(available({ planId: 'plan-1', revision: 1, assignments: [
            { sessionId: 's-today', date: '2026-11-22', status: 'moved' },
            { sessionId: 's-next', date: '2026-11-25', status: 'moved' },
            { sessionId: 's-late', date: '2026-12-04', status: 'moved' },
        ] }));
        reads.meta.mockResolvedValue({ setBy: { 's-today': 'auto_shift', 's-next': 'coach' } });
        const changed = (await read()).data.flatMap(row => (row.kind === 'session' ? [[row.sessionId, row.changedByAthlete]] : []));
        expect(changed).toEqual([['s-today', false], ['s-next', false], ['s-late', true]]);
    });

    it('leaves who changed a session unknown when that record cannot be read', async () => {
        reads.placement.mockResolvedValue(available({ planId: 'plan-1', revision: 1, assignments: [
            { sessionId: 's-today', date: '2026-11-22', status: 'moved' }] }));
        reads.meta.mockRejectedValue(new Error('unreadable'));
        const rows = (await read()).data.flatMap(row => (row.kind === 'session' ? [row] : []));
        expect(rows[0]).not.toHaveProperty('changedByAthlete');
        expect(rows[1]).toMatchObject({ sessionId: 's-next', changedByAthlete: false });
    });

    it('follows the governing plan per date when a newer plan overlaps', async () => {
        const newer = { ...basePlan, planId: 'plan-2', startDate: '2026-11-23', weekCount: 1, restDays: [],
            sessions: [session('n-1', 1, 'wednesday')] };
        await seedPlans([{ plan: basePlan, importedAt: '2026-11-10T08:00:00Z' }, { plan: newer, importedAt: '2026-11-18T08:00:00Z' }]);
        const rows = (await read()).data.flatMap(row => (row.kind === 'session' ? [`${row.planId}:${row.sessionId}`] : []));
        expect(rows).toEqual(['plan-1:s-today', 'plan-2:n-1', 'plan-1:s-late']);
    });

    it('keeps rows and reports invalid for an unreadable overlay, with changedByAthlete unknown', async () => {
        reads.placement.mockResolvedValue({ status: 'INVALID', issues: [] });
        const result = await read();
        expect(result.state).toBe('invalid');
        expect(result.data.length).toBe(4);
        expect(result.data[0]).not.toHaveProperty('changedByAthlete');
    });

    it('keeps rows and degrades the state when fixed activities cannot be read', async () => {
        reads.fixed.mockResolvedValue({ status: 'UNAVAILABLE' });
        const result = await read();
        expect(result.state).toBe('unavailable');
        expect(result.data.length).toBe(4);
        reads.fixed.mockRejectedValue(new Error('offline'));
        expect((await read()).state).toBe('unavailable');
    });

    it.each([['INVALID', 'invalid'], ['UNAVAILABLE', 'unavailable']])('reports %s plan reads without rows', async (status, state) => {
        reads.header.mockResolvedValue({ status, issues: [] });
        expect(await read()).toEqual({ data: [], state });
    });

    it('measures an empty schedule when no plan exists', async () => {
        reads.ids.mockResolvedValue(available([]));
        expect(await read()).toEqual({ data: [], state: 'measured' });
    });

    it('does not resolve placements for a past as-of date (Warsaw export date)', async () => {
        const result = await read('planning', '2026-11-20T23:30:00Z');
        expect(result).toEqual({ data: [], state: 'unavailable', reason: 'as_of_date_in_past' });
        expect(reads.ids).not.toHaveBeenCalled();
    });
});

import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    slots: [] as unknown[], cursor: 0, effect: null as null | (() => unknown),
    week: vi.fn(), save: vi.fn(), guard: vi.fn(),
}));

// Follow the repository's hook-based interaction tests; no DOM harness is installed.
vi.mock('react', async importOriginal => ({
    ...await importOriginal<typeof import('react')>(),
    useState: (initial: unknown) => {
        const index = mocks.cursor++;
        if (!(index in mocks.slots)) mocks.slots[index] = typeof initial === 'function' ? (initial as () => unknown)() : initial;
        return [mocks.slots[index], (value: unknown) => {
            mocks.slots[index] = typeof value === 'function' ? (value as (prev: unknown) => unknown)(mocks.slots[index]) : value;
        }];
    },
    useRef: (initial: unknown) => {
        const index = mocks.cursor++;
        if (!(index in mocks.slots)) mocks.slots[index] = { current: initial };
        return mocks.slots[index];
    },
    useCallback: (callback: unknown) => callback,
    useMemo: (factory: () => unknown) => factory(),
    useEffect: (effect: () => unknown) => { mocks.effect ??= effect; },
}));
vi.mock('../firebase', () => ({ getDb: vi.fn(), db: {}, auth: {} }));
vi.mock('../services/activeExternalPlanService', async importOriginal => ({
    ...await importOriginal<typeof import('../services/activeExternalPlanService')>(),
    activeExternalPlanService: { getGovernedPlanDays: mocks.week },
}));
vi.mock('../services/externalPlanService', () => ({ externalPlanService: { savePlacement: mocks.save } }));
vi.mock('../planShift/planShiftService', () => ({ movedSessionGuard: mocks.guard }));
vi.mock('../planShift/shiftEvidence', () => ({ readExecutions: vi.fn(async () => []), executionEvidence: vi.fn(() => new Map()) }));
vi.mock('../services/fixedActivityService', () => ({ fixedActivityService: {
    getActivitiesInRangeState: vi.fn(async () => ({ status: 'AVAILABLE', data: [], revision: null })) } }));
vi.mock('../services/planBlockService', () => ({ planBlockService: {
    getBlocksInRangeState: vi.fn(async () => ({ status: 'AVAILABLE', data: [], revision: null })) } }));
vi.mock('../engine/composer', () => ({ decisionComposer: {
    composeDailyDecisionInput: vi.fn(async () => ({ subjectiveCheckin: null, activeGoals: [], preferences: {} })) } }));
vi.mock('./ExternalPlanWeek', () => ({ ExternalPlanWeek: () => null }));
vi.mock('./ExternalPlanImport', () => ({ ExternalPlanImport: () => null }));
vi.mock('./WeekAheadStrip', () => ({ WeekAheadStrip: () => null }));
vi.mock('./schedule/ScheduleOverlayCard', () => ({ ScheduleOverlayCard: () => null }));
vi.mock('./schedule/ScheduleWindowsCard', () => ({ ScheduleWindowsCard: () => null }));

import { PlanView } from './PlanView';
import { executionEvidence, readExecutions } from '../planShift/shiftEvidence';
import { ExternalPlanWeek } from './ExternalPlanWeek';
import type { WeekMoves } from './planWeek/types';
import { SessionStartedError } from '../planShift/errors';
import { governedPlanDays } from '../services/activeExternalPlanService';
import { activePlan, MONDAY, SATURDAY } from '../planShift/athleteMove.testSupport';

type Props = { children?: ReactNode; [key: string]: unknown };
function walk(node: ReactNode): ReactElement<Props>[] {
    if (!isValidElement<Props>(node)) return [];
    return [node, ...Children.toArray(node.props.children).flatMap(walk)];
}
const render = () => {
    mocks.cursor = 0;
    return walk(PlanView({ userId: 'athlete-a', planningAuthorityMode: 'ledger' }) as ReactElement);
};
const week = () => render().find(element => element.type === ExternalPlanWeek)!;
const announced = () => render().find(element => element.props.className === 'plan-move-announcement')?.props.children;
const toToday = { sessionId: 'a', fromDate: MONDAY, toDate: SATURDAY, position: 0 };

/** Saturday, with a plan that starts on Monday: nothing governs today. */
const upcoming = activePlan([{ id: 'a', day: 'monday' }]);

async function mount(): Promise<WeekMoves> {
    render();
    mocks.effect!();
    await vi.waitFor(() => {
        if (!week()) throw new Error('still loading');
    });
    return week().props.moves as WeekMoves;
}

beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(`${SATURDAY}T10:00:00+01:00`));
    mocks.slots = [];
    mocks.effect = null;
    mocks.guard.mockResolvedValue('verify');
    mocks.save.mockResolvedValue(undefined);
    mocks.week.mockImplementation(async () => governedPlanDays(SATURDAY, Array.from({ length: 7 }, (_, offset) =>
        offset < 2 ? { status: 'MISSING' as const } : { status: 'AVAILABLE' as const, data: upcoming, revision: 'r' })));
});
afterEach(() => vi.useRealTimers());

describe('PlanView athlete moves before a plan starts', () => {
    it('saves to the upcoming plan, guarded against a started session, and announces it', async () => {
        const moves = await mount();
        await moves.commit(toToday);
        expect(mocks.guard).toHaveBeenCalledWith('athlete-a', upcoming, SATURDAY, expect.any(Array));
        expect(mocks.save).toHaveBeenCalledWith('athlete-a', { planId: 'synthetic-block', revision: 1,
            assignments: [{ sessionId: 'a', date: SATURDAY, status: 'moved', reason: null, movedFrom: MONDAY }] }, {},
        { expectedUpdatedAt: null, verify: 'verify' });
        expect(announced()).toBe('Session a moved to Saturday 2 January.');
    });

    it('shows the week without waiting for the started-session read', async () => {
        vi.mocked(readExecutions).mockImplementationOnce(() => new Promise<never>(() => {}));
        await expect(mount()).resolves.toBeDefined();
        expect(readExecutions).toHaveBeenCalled();
    });

    it('keeps the newest load\'s started sessions when an older read answers last', async () => {
        const answers: ((executions: never[]) => void)[] = [];
        const read = () => new Promise<never[]>(resolve => { answers.push(resolve); });
        vi.mocked(readExecutions).mockImplementationOnce(read).mockImplementationOnce(read);
        vi.mocked(executionEvidence)
            .mockImplementation(executions => new Map(executions.map(() => ['a', 'started' as const])));
        const moves = await mount();
        await moves.commit(toToday);
        await vi.waitFor(() => { if (answers.length < 2) throw new Error('no second read'); });
        const movable = () => (week().props.moves as WeekMoves).isMovable(upcoming.placed[0]);
        answers[1]([{} as never]);
        await vi.waitFor(() => { if (movable()) throw new Error('not applied'); });
        answers[0]([]);
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(movable()).toBe(false);
    });

    it('says that moving a session of a later plan with unreadable moves replaces them', async () => {
        mocks.week.mockImplementation(async () => governedPlanDays(SATURDAY, Array.from({ length: 7 }, (_, offset) =>
            offset < 2 ? { status: 'MISSING' as const }
                : { status: 'AVAILABLE' as const, data: { ...upcoming, placementOverlayInvalid: true as const }, revision: 'r' })));
        await mount();
        const text = render().filter(element => element.props.className === 'external-week-error').map(element => element.props.children).join('');
        expect(text).toContain('Moving one of those sessions replaces the earlier saved moves for good.');
    });

    it('reports an ordinary failure to the caller and leaves focus where it is', async () => {
        const moves = await mount();
        mocks.save.mockRejectedValueOnce(new Error('offline'));
        await expect(moves.commit(toToday)).resolves.toContain('could not be saved');
        expect((week().props.moves as WeekMoves).focusSessionId).toBeNull();
        await expect((week().props.moves as WeekMoves).commit(toToday)).resolves.toBeNull();
    });

    it('refuses to start another move while saving, and still says so once the save is done', async () => {
        const moves = await mount();
        let finish: () => void = () => {};
        mocks.save.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
        expect(moves.canStart()).toBe(true);
        const pending = moves.commit(toToday);
        expect((week().props.moves as WeekMoves).canStart()).toBe(false);
        expect(announced()).toBe('Your last move is still being saved. Wait a moment before moving another session.');
        await vi.waitFor(() => { if (mocks.save.mock.calls.length === 0) throw new Error('not saving'); });
        finish();
        await pending;
        expect(announced()).toBe('Session a moved to Saturday 2 January. The move you tried while it was saving did not start; try it again.');
        expect((week().props.moves as WeekMoves).canStart()).toBe(true);
    });

    it('ignores a second move while one is being saved', async () => {
        const moves = await mount();
        await Promise.all([moves.commit(toToday), moves.commit(toToday)]);
        expect(mocks.save).toHaveBeenCalledTimes(1);
    });

    it('reloads with a plain message when the session had been started', async () => {
        const moves = await mount();
        const loads = mocks.week.mock.calls.length;
        mocks.save.mockRejectedValueOnce(new SessionStartedError('a'));
        await moves.commit(toToday);
        expect(mocks.week.mock.calls.length).toBeGreaterThan(loads);
        expect(week().props.writeError).toContain('already been started');
        expect(announced()).toBe('');
    });
});

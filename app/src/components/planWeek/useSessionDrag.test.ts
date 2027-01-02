import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ slots: [] as unknown[], cursor: 0, effects: [] as (() => unknown)[],
    deps: [] as (readonly unknown[] | undefined)[] }));
vi.mock('react', async importOriginal => ({
    ...await importOriginal<typeof import('react')>(),
    useState: (initial: unknown) => {
        const index = mocks.cursor++;
        if (!(index in mocks.slots)) mocks.slots[index] = initial;
        return [mocks.slots[index], (value: unknown) => { mocks.slots[index] = value; }];
    },
    useRef: (initial: unknown) => {
        const index = mocks.cursor++;
        if (!(index in mocks.slots)) mocks.slots[index] = { current: initial };
        return mocks.slots[index];
    },
    // Runs an effect as React does: again only when a dependency changed.
    useEffect: (effect: () => unknown, deps?: readonly unknown[]) => {
        const index = mocks.cursor++;
        const previous = mocks.deps[index];
        mocks.deps[index] = deps;
        if (!deps || !previous || deps.some((value, at) => !Object.is(value, previous[at]))) mocks.effects.push(effect);
    },
}));

import { activePlan, MONDAY, SATURDAY } from '../../planShift/athleteMove.testSupport';
import type { MovePlan } from '../../planShift/athleteMove';
import { dropTargetAt } from './dropTarget';
import type { WeekMoves } from './types';
import { useSessionDrag } from './useSessionDrag';

const card = (id: string, top: number) => ({ dataset: { dropSession: id }, getBoundingClientRect: () => ({ top, height: 40 }) });
const day = (date: string, cards: ReturnType<typeof card>[]) => ({ dataset: { dropDate: date }, querySelectorAll: () => cards });
const root = (found: ReturnType<typeof day> | null) =>
    ({ elementFromPoint: () => ({ closest: () => found }) }) as unknown as Pick<Document, 'elementFromPoint'>;

describe('dropTargetAt', () => {
    const cards = [card('x', 0), card('dragged', 50), card('y', 100)];
    const dragged = { sessionId: 'dragged', date: 'd' };

    it('counts the cards above the pointer, ignoring the dragged one', () => {
        expect(dropTargetAt(0, 5, dragged, root(day('d', cards)))).toEqual({ date: 'd', position: 0 });
        expect(dropTargetAt(0, 60, dragged, root(day('d', cards)))).toEqual({ date: 'd', position: 1 });
        expect(dropTargetAt(0, 130, dragged, root(day('d', cards)))).toEqual({ date: 'd', position: 2 });
    });

    it('does not ignore a card of another day that shares the dragged id', () => {
        expect(dropTargetAt(0, 60, { sessionId: 'x', date: 'elsewhere' }, root(day('d', [card('x', 0)])))).toEqual({ date: 'd', position: 1 });
    });

    it('finds no target outside a day', () => {
        expect(dropTargetAt(0, 0, dragged, root(null))).toBeNull();
    });
});

describe('useSessionDrag', () => {
    const [item] = activePlan([{ id: 'a', day: 'monday' }]).placed;
    const keyListeners = new Map<string, (event: { key: string }) => void>();
    let plan: MovePlan;
    const commit = vi.fn(async () => {});
    const announce = vi.fn();
    const canStart = vi.fn(() => true);
    const moves = { preview: () => plan, commit, announce, canStart } as unknown as WeekMoves;
    const frames: (() => void)[] = [];
    const scrollBy = vi.fn((_x: number, y: number) => { window.scrollY += y; });
    const nextFrame = () => frames.splice(0).forEach(run => run());

    beforeEach(() => {
        mocks.slots = [];
        mocks.deps = [];
        plan = { kind: 'save', assignments: [] };
        vi.clearAllMocks();
        frames.length = 0;
        vi.stubGlobal('window', { innerHeight: 800, scrollY: 0, scrollBy, removeEventListener: vi.fn(),
            requestAnimationFrame: (run: () => void) => frames.push(run), cancelAnimationFrame: () => { frames.length = 0; },
            addEventListener: (type: string, listener: () => void) => keyListeners.set(type, listener) });
        vi.stubGlobal('document', {
            ...root(day(SATURDAY, [])),
            documentElement: { scrollHeight: 840 },
            addEventListener: (type: string, listener: (event: { key: string }) => void) => keyListeners.set(type, listener),
            removeEventListener: vi.fn(),
        });
    });
    afterEach(() => vi.unstubAllGlobals());

    const Render = () => {
        mocks.cursor = 0;
        mocks.effects = [];
        const result = useSessionDrag(moves);
        mocks.effects.forEach(effect => effect());
        return result;
    };
    const down = () => Render().handleProps(item).onPointerDown(
        { button: 0, pointerId: 1, preventDefault: vi.fn(), currentTarget: { setPointerCapture: vi.fn() } } as never);
    const over = () => Render().handleProps(item).onPointerMove({ clientX: 10, clientY: 300 } as never);
    const up = () => Render().handleProps(item).onPointerUp();

    it('retargets when the page scrolls under a still pointer, and saves the previewed day', () => {
        down();
        over();
        const added = vi.spyOn(window, 'addEventListener');
        Render();
        over();
        over();
        Render();
        expect(added.mock.calls.filter(([type]) => type === 'scroll')).toHaveLength(0);
        document.elementFromPoint = root(day(MONDAY, [])).elementFromPoint;
        (keyListeners.get('scroll') as unknown as () => void)();
        expect(Render().drag?.target?.date).toBe(MONDAY);
        up();
        expect(commit).toHaveBeenCalledWith({ sessionId: 'a', fromDate: MONDAY, toDate: MONDAY, position: 0 });
    });

    const overEdge = () => Render().handleProps(item).onPointerMove({ clientX: 10, clientY: 780 } as never);

    it('keeps scrolling under a pointer resting at the edge, until the page ends', () => {
        down();
        Render();
        expect(frames).toHaveLength(0);
        overEdge();
        expect(scrollBy).toHaveBeenCalledTimes(1);
        nextFrame();
        nextFrame();
        expect(scrollBy).toHaveBeenCalledTimes(3);
        // 40px of page left: three steps of 16 reach it.
        nextFrame();
        expect(scrollBy).toHaveBeenCalledTimes(3);
        expect(frames).toHaveLength(0);
    });

    it.each(['release', 'pointercancel', 'Escape', 'lost capture', 'unmount'])('stops scrolling on %s', reason => {
        const cleanups: (() => void)[] = [];
        const Run = () => {
            mocks.cursor = 0;
            mocks.effects = [];
            const result = useSessionDrag(moves);
            mocks.effects.forEach(effect => { const cleanup = effect(); if (typeof cleanup === 'function') cleanups.push(cleanup as () => void); });
            return result;
        };
        down();
        Run().handleProps(item).onPointerMove({ clientX: 10, clientY: 780 } as never);
        Run();
        expect(frames).toHaveLength(1);
        if (reason === 'release') Run().handleProps(item).onPointerUp();
        if (reason === 'pointercancel') Run().handleProps(item).onPointerCancel();
        if (reason === 'Escape') keyListeners.get('keydown')!({ key: 'Escape' });
        if (reason === 'lost capture') Run().handleProps(item).onLostPointerCapture();
        if (reason === 'unmount') cleanups.forEach(cleanup => cleanup());
        else nextFrame();
        expect(frames).toHaveLength(0);
        expect(scrollBy).toHaveBeenCalledTimes(1);
    });

    it('does not start while a save is pending', () => {
        canStart.mockReturnValueOnce(false);
        down();
        expect(Render().drag).toBeNull();
    });

    it('saves the drop the pointer ends on', () => {
        down();
        over();
        expect(Render().drag?.target).toEqual({ date: SATURDAY, position: 0 });
        up();
        expect(commit).toHaveBeenCalledWith({ sessionId: 'a', fromDate: MONDAY, toDate: SATURDAY, position: 0 });
        expect(Render().drag).toBeNull();
    });

    it('writes nothing for a refused drop and says why', () => {
        plan = { kind: 'refused', message: 'Not there.' };
        down();
        over();
        up();
        expect(commit).not.toHaveBeenCalled();
        expect(announce).toHaveBeenCalledWith('Not there.');
    });

    it('writes nothing for a drop that changes nothing', () => {
        plan = { kind: 'noop' };
        down();
        over();
        up();
        expect(commit).not.toHaveBeenCalled();
    });

    it.each(['pointercancel', 'Escape'])('is abandoned on %s', reason => {
        down();
        over();
        if (reason === 'Escape') {
            Render();
            keyListeners.get('keydown')!({ key: 'Escape' });
        } else Render().handleProps(item).onPointerCancel();
        up();
        expect(commit).not.toHaveBeenCalled();
    });
});

import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ slots: [] as unknown[], cursor: 0 }));
vi.mock('react', async importOriginal => ({
    ...await importOriginal<typeof import('react')>(),
    useState: (initial: unknown) => {
        const index = mocks.cursor++;
        if (!(index in mocks.slots)) mocks.slots[index] = typeof initial === 'function' ? (initial as () => unknown)() : initial;
        return [mocks.slots[index], (value: unknown) => {
            mocks.slots[index] = typeof value === 'function' ? (value as (prev: unknown) => unknown)(mocks.slots[index]) : value;
        }];
    },
    useRef: (initial: unknown) => ({ current: initial }),
    useEffect: () => {},
}));

import { activePlan, MONDAY, SATURDAY } from '../planShift/athleteMove.testSupport';
import { ExternalPlanWeek } from './ExternalPlanWeek';
import { WeekMatrix } from './planWeek/WeekMatrix';
import { WeekSessionCard } from './planWeek/WeekSessionCard';
import { WeekSessionDetails } from './planWeek/WeekSessionDetails';
import { detailsId, sessionKey } from './planWeek/weekLabels';
import type { WeekMoves } from './planWeek/types';

type Props = { children?: ReactNode; [key: string]: unknown };
function walk(node: ReactNode): ReactElement<Props>[] {
    if (!isValidElement<Props>(node)) return [];
    return [node, ...Children.toArray(node.props.children).flatMap(walk)];
}
// Two plans of one week that use the same session id.
const placed = [...activePlan([{ id: 'a', day: 'monday' }]).placed,
    ...activePlan([{ id: 'a', day: 'tuesday' }], { planId: 'other-block' }).placed];
const TUESDAY = '2027-01-05';
const render = () => {
    mocks.cursor = 0;
    return walk(ExternalPlanWeek({ userId: 'u', planTitle: 'Synthetic', weekStartDate: SATURDAY, today: SATURDAY, placed,
        critique: null, onProposeReplacement: vi.fn(), onConfirmReplacement: vi.fn(), onChooseDate: vi.fn() }) as ReactElement);
};
const cardsOf = (matrix: ReactElement<Props>) => {
    mocks.slots.length = Math.max(mocks.slots.length, mocks.cursor);
    return walk(WeekMatrix(matrix.props as never) as ReactElement).filter(element => element.type === WeekSessionCard);
};

beforeEach(() => { mocks.slots = []; });

describe('sessions of different plans sharing an id', () => {
    it('expands only the one chosen', () => {
        const matrix = () => render().find(element => element.type === WeekMatrix)!;
        (matrix().props.onToggleDetails as (key: string) => void)(sessionKey(placed[1]));
        expect(render().filter(element => element.type === WeekSessionDetails)).toHaveLength(1);
        expect(cardsOf(matrix()).map(card => card.props.isExpanded)).toEqual([false, true]);
    });

    it('has a details panel id and a focus target of its own', () => {
        expect(detailsId(sessionKey(placed[0]))).not.toBe(detailsId(sessionKey(placed[1])));
        const matrix = render().find(element => element.type === WeekMatrix)!;
        const moves = { isMovable: () => false, focusSessionId: `${TUESDAY}|a` } as unknown as WeekMoves;
        const focused = cardsOf({ ...matrix, props: { ...matrix.props, moves } }).map(card => card.props.shouldFocus);
        expect(focused).toEqual([false, true]);
        expect(MONDAY).not.toBe(TUESDAY);
    });
});

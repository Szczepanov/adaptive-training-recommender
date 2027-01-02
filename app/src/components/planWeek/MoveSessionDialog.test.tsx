import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ slots: [] as unknown[], cursor: 0 }));
vi.mock('react', async importOriginal => ({
    ...await importOriginal<typeof import('react')>(),
    useState: (initial: unknown) => {
        const index = mocks.cursor++;
        if (!(index in mocks.slots)) mocks.slots[index] = initial;
        return [mocks.slots[index], (value: unknown) => { mocks.slots[index] = value; }];
    },
    useRef: () => ({ current: null }),
}));
vi.mock('react-dom', () => ({ createPortal: (node: unknown) => node }));
vi.mock('../useOverlayDialog', () => ({ useOverlayDialog: () => {} }));

import { planAthleteMove, isMovable } from '../../planShift/athleteMove';
import { activePlan, context, MONDAY, SATURDAY } from '../../planShift/athleteMove.testSupport';
import { MoveSessionDialog } from './MoveSessionDialog';
import type { WeekMoves } from './types';

type Props = { children?: ReactNode; [key: string]: unknown };
function walk(node: ReactNode): ReactElement<Props>[] {
    if (!isValidElement<Props>(node)) return [];
    return [node, ...Children.toArray(node.props.children).flatMap(walk)];
}

const source = activePlan([{ id: 'a', day: 'monday' }, { id: 'b', day: 'wednesday' }],
    { assignments: [{ sessionId: 'b', date: '2027-01-06', status: 'planned' }] });
vi.stubGlobal('document', { body: {} });
const commit = vi.fn(async () => {});
const onClose = vi.fn();
const moves: WeekMoves = { isMovable: item => isMovable(item, SATURDAY), preview: move => planAthleteMove(source, move, context(source)),
    commit, announce: vi.fn(), focusSessionId: null, onFocused: vi.fn() };
const render = () => {
    mocks.cursor = 0;
    return walk(MoveSessionDialog({ item: source.placed.find(item => item.session.id === 'a')!,
        dates: context(source).days.map(day => day.date), sessions: source.placed, moves, onClose }) as ReactElement);
};
const selects = () => render().filter(element => element.type === 'select');
const saveButton = () => render().find(element => element.props.className === 'external-week-accept')!;
const choose = (index: number, value: string) => (selects()[index].props.onChange as (event: unknown) => void)({ target: { value } });

beforeEach(() => {
    mocks.slots = [];
    vi.clearAllMocks();
});

describe('MoveSessionDialog', () => {
    it('cannot save before anything changes', () => {
        expect(saveButton().props.disabled).toBe(true);
        expect(selects()).toHaveLength(1);
    });

    it('saves a move to an empty day', () => {
        choose(0, SATURDAY);
        (saveButton().props.onClick as () => void)();
        expect(onClose).toHaveBeenCalled();
        expect(commit).toHaveBeenCalledWith({ sessionId: 'a', fromDate: MONDAY, toDate: SATURDAY, position: 0, reason: null });
    });

    it('asks for a position on an occupied day, last by default', () => {
        choose(0, '2027-01-06');
        const position = selects()[1];
        expect(position.props.value).toBe(1);
        const labels = walk(position).filter(element => element.type === 'option').map(element => [element.props.children].flat().join(''));
        expect(labels).toEqual(['First', 'After Session b']);
    });
});

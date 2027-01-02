import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ slots: [] as unknown[], cursor: 0, focus: vi.fn(), dismiss: undefined as unknown }));
vi.mock('react', async importOriginal => ({
    ...await importOriginal<typeof import('react')>(),
    useState: (initial: unknown) => {
        const index = mocks.cursor++;
        if (!(index in mocks.slots)) mocks.slots[index] = initial;
        return [mocks.slots[index], (value: unknown) => { mocks.slots[index] = value; }];
    },
    useRef: () => ({ current: { focus: mocks.focus } }),
}));
vi.mock('react-dom', () => ({ createPortal: (node: unknown) => node }));
vi.mock('../useOverlayDialog', () => ({ useOverlayDialog: (_open: boolean, _panel: unknown, onDismiss?: () => void) => {
    mocks.dismiss = onDismiss;
} }));

import { planAthleteMove, isMovable } from '../../planShift/athleteMove';
import { activePlan, context, MONDAY, SATURDAY } from '../../planShift/athleteMove.testSupport';
import { PlacementReasonPicker } from '../PlacementReasonPicker';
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
const commit = vi.fn(async (): Promise<string | null> => null);
const onClose = vi.fn();
const moves: WeekMoves = { isMovable: item => isMovable(item, SATURDAY), preview: move => planAthleteMove(source, move, context(source)),
    commit, canStart: () => true, announce: vi.fn(), focusSessionId: null, onFocused: vi.fn() };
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

    it('keeps the choice and shows why when a save fails, and closes only after one succeeds', async () => {
        let finish: (error: string | null) => void = () => {};
        commit.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
        choose(0, SATURDAY);
        const click = saveButton().props.onClick as () => Promise<void>;
        const pending = click();
        expect(saveButton().props.disabled).toBe(true);
        finish('That change could not be saved.');
        await pending;
        expect(onClose).not.toHaveBeenCalled();
        expect(render().some(element => element.props.role === 'alert' && element.props.children === 'That change could not be saved.')).toBe(true);
        expect(selects()[0].props.value).toBe(SATURDAY);
        await (saveButton().props.onClick as () => Promise<void>)();
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('holds every control and dismissal while saving, and releases them after a failure', async () => {
        let finish: (error: string | null) => void = () => {};
        commit.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
        choose(0, '2027-01-06');
        const held = () => {
            const elements = render();
            return [...elements.filter(element => element.type === 'select' || element.type === PlacementReasonPicker),
                elements.find(element => element.props.className === 'external-week-cancel')!].map(element => element.props.disabled === true);
        };
        const pending = (saveButton().props.onClick as () => Promise<void>)();
        // Focus leaves the button that is about to be disabled without leaving the dialog.
        expect(mocks.focus).toHaveBeenCalled();
        expect(held()).toEqual([true, true, true, true]);
        expect(mocks.dismiss).toBeUndefined();
        finish('That change could not be saved.');
        await pending;
        expect(held()).toEqual([false, false, false, false]);
        expect(mocks.dismiss).toBe(onClose);
    });

    it('uses the shared overlay geometry', () => {
        const classes = render().map(element => String(element.props.className ?? ''));
        expect(classes.some(name => name.includes('overlay-viewport overlay-viewport--sheet'))).toBe(true);
        expect(classes.some(name => name.includes('overlay-panel'))).toBe(true);
    });

    it('saves a move to an empty day', async () => {
        choose(0, SATURDAY);
        await (saveButton().props.onClick as () => Promise<void>)();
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

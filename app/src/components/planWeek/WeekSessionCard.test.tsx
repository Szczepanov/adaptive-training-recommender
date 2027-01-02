import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ effect: null as null | (() => void), ref: { current: null as unknown } }));
vi.mock('react', async importOriginal => ({
    ...await importOriginal<typeof import('react')>(),
    useRef: () => mocks.ref,
    useEffect: (effect: () => void) => { mocks.effect = effect; },
}));

import { activePlan, SATURDAY } from '../../planShift/athleteMove.testSupport';
import { WeekSessionCard } from './WeekSessionCard';

describe('focus after a move', () => {
    it('goes to the first control left when the card has no Move button', () => {
        const focus = vi.fn();
        const onFocused = vi.fn();
        mocks.ref.current = { querySelector: () => ({ focus }) };
        WeekSessionCard({ item: activePlan([{ id: 'a', day: 'monday' }]).placed[0], index: 0, count: 1, today: SATURDAY,
            isLocked: false, isExpanded: false, onToggleDetails: vi.fn(), onReschedule: vi.fn(), isDragged: false,
            isDropBefore: false, shouldFocus: true, onFocused });
        mocks.effect!();
        expect(focus).toHaveBeenCalled();
        expect(onFocused).toHaveBeenCalled();
    });
});

import { describe, expect, it } from 'vitest';
import { activePlan } from './athleteMove.testSupport';
import { sortDaySessions } from './dayOrder';

const ids = (items: readonly { session: { id: string } }[]) => items.map(item => item.session.id);

describe('sortDaySessions', () => {
    it('follows the order the plan lists the sessions in, not their ids', () => {
        const source = activePlan([{ id: 'z', day: 'monday' }, { id: 'a', day: 'monday' }]);
        expect(ids(sortDaySessions(source.placed))).toEqual(['z', 'a']);
    });

    it('puts the authored intraday order before the plan order', () => {
        const source = activePlan([{ id: 'late', day: 'monday', order: 2 }, { id: 'early', day: 'monday', order: 1 }]);
        expect(ids(sortDaySessions(source.placed))).toEqual(['early', 'late']);
    });

    it('lets the order the athlete chose win over both, without changing the input', () => {
        const source = activePlan([{ id: 'a', day: 'monday', order: 1 }, { id: 'b', day: 'monday', order: 2 }], {
            assignments: [{ sessionId: 'a', date: '2027-01-04', status: 'planned', dayOrder: 2 },
                { sessionId: 'b', date: '2027-01-04', status: 'planned', dayOrder: 1 }],
        });
        const before = ids(source.placed);
        expect(ids(sortDaySessions(source.placed))).toEqual(['b', 'a']);
        expect(ids(source.placed)).toEqual(before);
    });
});

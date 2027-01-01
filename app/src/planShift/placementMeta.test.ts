import { describe, expect, it } from 'vitest';
import { currentPlacementMeta, nextSetBy, parsePlacementMeta, replaySetBy } from './placementMeta';

const MON = '2027-01-04';
const TUE = '2027-01-05';
const WED = '2027-01-06';
const planned = (sessionId: string, date: string) => ({ sessionId, date, status: 'planned' as const });
const moved = (sessionId: string, date: string, movedFrom: string) => ({ sessionId, date, status: 'moved' as const, movedFrom });
const meta = { userId: 'u1', planId: 'p', revision: 1, placementUpdatedAt: 't1', setBy: { a: 'coach' },
    autoShift: { missedSince: MON, shiftedOn: TUE, eventId: 'e1' } };
const overlay = { userId: 'u1', planId: 'p', revision: 1, assignments: [], updatedAt: 't1' };

describe('placement metadata', () => {
    it('reads valid metadata and rejects anything else', () => {
        expect(parsePlacementMeta(meta, 'u1', 'p', 1)).toEqual(meta);
        for (const broken of [null, [], { ...meta, userId: 'u2' }, { ...meta, revision: 2 }, { ...meta, setBy: { a: 'athlete' } },
            { ...meta, setBy: Object.fromEntries(Array.from({ length: 121 }, (_, i) => [`s${i}`, 'coach'])) },
            { ...meta, autoShift: { ...meta.autoShift, missedSince: 'yesterday' } }]) {
            expect(parsePlacementMeta(broken, 'u1', 'p', 1)).toBeNull();
        }
    });

    it('counts as missing when it describes another version of the overlay', () => {
        expect(currentPlacementMeta(meta, overlay)).toEqual(meta);
        expect(currentPlacementMeta(meta, { ...overlay, updatedAt: 't2' })).toBeNull();
        expect(currentPlacementMeta(meta, null)).toBeNull();
    });

    it('credits only changed sessions to the writer, and removes the entry when the athlete moves one', () => {
        const before = [planned('a', MON), planned('b', TUE)];
        expect(nextSetBy(before, [planned('a', MON), moved('b', WED, TUE)], { a: 'coach' }, 'auto_shift')).toEqual({ a: 'coach', b: 'auto_shift' });
        expect(nextSetBy(before, [moved('a', WED, MON), planned('b', TUE)], { a: 'coach', b: 'coach' }, 'athlete')).toEqual({ b: 'coach' });
    });

    it('an undo gives a coach date back to the coach, not to the athlete', () => {
        const byCoach = { recordedAt: '1', origin: 'coach' as const, previous: [], assignments: [planned('a', MON), planned('b', TUE)] };
        const shift = { recordedAt: '2', origin: 'auto_shift' as const, previous: byCoach.assignments, assignments: [moved('a', TUE, MON), moved('b', WED, TUE)] };
        const undo = { recordedAt: '3', previous: shift.assignments, assignments: [{ ...planned('a', MON), status: 'completed' as const }, planned('b', TUE)] };
        expect(replaySetBy([undo, shift, byCoach])).toEqual({ b: 'coach' });
        expect(replaySetBy([byCoach, shift])).toEqual({ a: 'auto_shift', b: 'auto_shift' });
    });
});

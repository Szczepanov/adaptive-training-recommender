import { describe, expect, it } from 'vitest';
import { buildLedgerExport } from './buildLedgerExport.ts';
import { renderLedgerExportCompact } from './compact/renderLedgerExportCompact.ts';
import { fullInput, fullRecords, occurrence, preferences } from './ledgerExportFixtures.testSupport.ts';
import type { OccurrenceInput } from './inputs.ts';

const withProfile = { ...preferences, performanceProfile: {
    estimated1RmKg: { conventional_deadlift: 190, bench_press: 90, front_squat: 110 },
    strength: { estimated1RmKg: { conventional_deadlift: 200 } },
    estimated1RmSources: {
        conventional_deadlift: { source: 'manual' as const, computedAt: '2027-01-04T10:00:00Z' },
        bench_press: { source: 'derived' as const },
    },
} };

const day = (n: number) => `2026-11-${String(n).padStart(2, '0')}`;
const strengthOccurrences = (total: number, lines = 3): OccurrenceInput[] => Array.from({ length: total }, (_, i) => ({
    ...occurrence, performedOccurrenceId: `occ-${String(i).padStart(2, '0')}`, localDate: day(20 - (i % 14)),
    exerciseSets: { value: Array.from({ length: lines }, (__, n) => `line ${n}`) },
}));
const build = (over: Record<string, unknown>, purpose: 'morning' | 'planning' | 'diagnostic' = 'planning') =>
    buildLedgerExport(fullInput({ purpose, records: { ...fullRecords(), ...over } }));

describe('facts.strengthMaxes', () => {
    it('exports each stored value with its origin, preferring the strength profile', () => {
        const maxes = build({ preferences: withProfile }).facts.strengthMaxes;
        expect(maxes.state).toBe('measured');
        expect(maxes.items.map(row => [row.fields.exerciseId.value, row.fields.valueKg.value, row.fields.origin.value, row.fields.origin.state]))
            .toEqual([['bench_press', 90, 'derived', 'measured'], ['conventional_deadlift', 200, 'manual', 'measured'], ['front_squat', 110, null, 'not_recorded']]);
        expect(maxes.items[1].fields.valueKg.unit).toBe('kg');
        expect(maxes.droppedUndated).toBe(0);
    });

    it('is not applicable in the morning and unavailable when preferences were not read', () => {
        expect(build({ preferences: withProfile }, 'morning').facts.strengthMaxes).toMatchObject({ state: 'not_applicable', items: [] });
        expect(build({ preferences: undefined }).facts.strengthMaxes.state).toBe('unavailable');
    });

    it('prints one compact line each', () => {
        const out = renderLedgerExportCompact(build({ preferences: withProfile }));
        expect(out).toContain('Conventional Deadlift: 200 kg (entered by athlete, 2027-01-04)');
        expect(out).toContain('Bench Press: 90 kg (estimated from logged sets, date not recorded)');
        expect(out).toContain('Front Squat: 110 kg (origin not recorded, date not recorded)');
    });
});

describe('facts.performedTraining exerciseSets', () => {
    const sets = (ledger: ReturnType<typeof build>) => ledger.facts.performedTraining.items.map(row => row.fields.exerciseSets);

    it('caps planning to the newest 12 occurrences and counts the omitted ones', () => {
        const ledger = build({ performedOccurrences: strengthOccurrences(14) });
        const values = sets(ledger);
        expect(values.filter(value => value.value !== null)).toHaveLength(12);
        const omitted = ledger.facts.performedTraining.items.filter(row => row.fields.exerciseSets.state === 'not_applicable');
        expect(omitted.map(row => row.id)).toEqual(['occ-13', 'occ-12']);
        expect(renderLedgerExportCompact(ledger)).toContain('exercise detail omitted for 2 older occurrences');
        expect(build({ performedOccurrences: strengthOccurrences(14) }, 'diagnostic').facts.performedTraining.items
            .every(row => row.fields.exerciseSets.value !== null)).toBe(true);
    });

    it('cuts long detail to the line cap with a final count', () => {
        const value = sets(build({ performedOccurrences: strengthOccurrences(1, 50) }))[0].value as string[];
        expect(value).toHaveLength(40);
        expect(value.at(-1)).toBe('… 11 more lines omitted');
        const diagnostic = sets(build({ performedOccurrences: strengthOccurrences(1, 90) }, 'diagnostic'))[0].value as string[];
        expect(diagnostic).toHaveLength(80);
    });

    it('redacts e-mail addresses in the set lines', () => {
        const rows = strengthOccurrences(1).map(row => ({ ...row, exerciseSets: { value: ['note for someone@example.com'] } }));
        expect(JSON.stringify(sets(build({ performedOccurrences: rows })))).not.toContain('@example.com');
    });

    it('is not applicable in the morning and prints as lines in planning', () => {
        expect(sets(build({ performedOccurrences: strengthOccurrences(1) }, 'morning'))[0]).toMatchObject({ value: null, state: 'not_applicable' });
        expect(renderLedgerExportCompact(build({ performedOccurrences: strengthOccurrences(1) }))).toContain('- line 0\n- line 1');
    });
});

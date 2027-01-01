/** `facts.strengthMaxes`: the stored per-exercise 1RM values, never recomputed or windowed. */
import { collect, type BuildContext } from './buildContext.ts';
import type { LedgerExportRecords } from './inputs.ts';
import { collection, fact, rangedFact, record } from './ledgerValue.ts';
import type { LedgerFacts } from './schema.ts';

type Preferences = NonNullable<LedgerExportRecords['preferences']>;

function maxRows(preferences: Preferences) {
    const profile = preferences.performanceProfile;
    const values = { ...profile?.estimated1RmKg, ...profile?.strength?.estimated1RmKg };
    return Object.entries(values).map(([exerciseId, valueKg]) => ({
        exerciseId, valueKg, provenance: profile?.estimated1RmSources?.[exerciseId],
    }));
}

export function buildStrengthMaxes(records: LedgerExportRecords, context: BuildContext): LedgerFacts['strengthMaxes'] {
    if (context.purpose === 'morning') return collection('preferences', 'not_applicable', []);
    const preferences = records.preferences;
    return collect(context, {
        key: 'preferences',
        records: preferences === undefined ? undefined : preferences ? maxRows(preferences) : [],
        toItem: row => {
            const base = { source: 'preferences', absent: 'not_recorded' as const };
            return record(row.exerciseId, null, {
                exerciseId: fact(row.exerciseId, base),
                valueKg: rangedFact(row.valueKg, { min: 0, max: 1000, minExclusive: true }, { ...base, unit: 'kg' }),
                origin: fact(row.provenance?.source, base),
                recordedAt: fact(row.provenance?.computedAt, base),
            });
        },
    });
}

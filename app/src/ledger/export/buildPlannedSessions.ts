/** `coachingHistory.plannedSessions`: the governed plan schedule from the as-of date forward. */
import { addDaysToLocalDateString } from '../../utils/localDate.ts';
import { collect, type BuildContext } from './buildContext.ts';
import type { LedgerExportRecords, PlannedSessionInput } from './inputs.ts';
import { fact, fieldMap, record } from './ledgerValue.ts';
import { PLANNED_SESSION_FIELDS, type LedgerValue } from './schema.ts';
import { PLACEMENT_FORWARD_DAYS } from './window.ts';

type Field = typeof PLANNED_SESSION_FIELDS[number];
const REST_FIELDS: ReadonlySet<Field> = new Set(['kind', 'planId', 'revision', 'date']);

export function plannedRowId(row: PlannedSessionInput): string {
    const revision = `${row.planId}@${row.revision}`;
    // A session id may itself read `rest:<date>`, so rest days use a separator sessions never have.
    return row.kind === 'rest' ? `${revision}/rest/${row.date}` : `${revision}:${row.sessionId}`;
}

function values(row: PlannedSessionInput): Record<Field, LedgerValue<unknown>> {
    const base = { source: 'adaptive', observedOn: row.date };
    const optional = { ...base, absent: 'not_recorded' as const };
    const minutes = { ...optional, unit: 'min' };
    const source: Partial<Record<Field, unknown>> = row;
    return fieldMap(PLANNED_SESSION_FIELDS, key => {
        if (row.kind === 'rest' && !REST_FIELDS.has(key)) return fact(null, { ...base, absent: 'not_applicable' });
        if (key === 'changedByAthlete') return fact(source[key], { ...base, absent: 'invalid' });
        if (key === 'durationMin' || key === 'durationMax') return fact(source[key], minutes);
        if (key === 'prescription') {
            if (row.kind === 'session' && row.prescription === null) return fact(null, { ...base, absent: 'invalid' });
            const lines = row.kind === 'session' && row.prescription?.length ? [...row.prescription] : null;
            return fact(lines, optional);
        }
        return fact(source[key], optional);
    });
}

export function buildPlannedSessions(records: LedgerExportRecords, context: BuildContext) {
    return collect(context, {
        key: 'external_plan_schedule',
        records: records.plannedSessions,
        dateOf: row => row.date,
        bounds: { from: context.asOfDate, to: addDaysToLocalDateString(context.asOfDate, PLACEMENT_FORWARD_DAYS[context.purpose]) },
        toItem: row => record(plannedRowId(row), row.date, values(row)),
    });
}

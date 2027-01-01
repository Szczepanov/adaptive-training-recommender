import { describe, expect, it } from 'vitest';
import { buildLedgerExport } from './buildLedgerExport.ts';
import { renderLedgerExportCompact } from './compact/renderLedgerExportCompact.ts';
import { renderLedgerExport } from './renderLedgerExport.ts';
import { FAKE_EMAIL, FAKE_USER_ID, fullInput, fullRecords, plannedRows } from './ledgerExportFixtures.testSupport.ts';
import type { LedgerExportRecords } from './inputs.ts';
import type { LedgerPurpose } from './schema.ts';

const input = (purpose: LedgerPurpose = 'planning', records: Partial<LedgerExportRecords> = {}) =>
    fullInput({ purpose, records: { ...fullRecords(), ...records } });
const compact = (purpose: LedgerPurpose, records: Partial<LedgerExportRecords> = {}) =>
    renderLedgerExportCompact(buildLedgerExport(input(purpose, records)));
const count = (text: string, part: string) => text.split(part).length - 1;

describe('coachingHistory.plannedSessions', () => {
    it('exports session and rest rows with state-bearing fields', () => {
        const planned = buildLedgerExport(input()).coachingHistory.plannedSessions;
        expect(planned.state).toBe('measured');
        expect(planned.items.map(row => row.id)).toEqual(['plan-1@2:s4', 'plan-1@2/rest/2026-11-21', 'plan-1@2:s3']);
        const [today, rest] = planned.items;
        expect(today.fields.prescription.value).toEqual(['Back Squat: 4×5 @ 117.5 kg, RPE 7, rest 180 s']);
        expect(today.fields.changedByAthlete).toMatchObject({ value: false, state: 'measured' });
        expect(rest.fields.kind.value).toBe('rest');
        for (const key of ['sessionId', 'status', 'title', 'prescription', 'fallback'] as const) {
            expect(rest.fields[key]).toMatchObject({ value: null, state: 'not_applicable' });
        }
    });

    it('prints each session once, with loads, in date order and rest days on one line', () => {
        const out = compact('planning');
        expect(count(out, 'Openers')).toBe(1);
        expect(count(out, 'Back Squat: 4×5 @ 117.5 kg, RPE 7, rest 180 s')).toBe(2);
        expect(out).toContain('2026-11-21 rest day (authored) plan-1@2/rest/2026-11-21');
        expect(out.indexOf('rest day (authored)')).toBeLessThan(out.indexOf('Tempo intervals'));
        expect(count(out, 'plan-1@2:s3')).toBe(1);
    });

    it('omits future prescription lines from the morning export but keeps today\'s', () => {
        const out = compact('morning');
        expect(count(out, 'Back Squat: 4×5')).toBe(1);
        expect(out).toContain('prescription lines after 2026-11-20 are omitted');
    });

    it('labels a future placement the measured schedule does not contain', () => {
        const out = compact('planning', { plannedSessions: plannedRows().filter(row => row.date !== '2026-11-22') });
        expect(out).toContain('placements outside the schedule (the plan in force on that date does not include them)');
        expect(out).toContain('Tempo intervals');
    });

    it('says nothing is planned only when the schedule is measured', () => {
        const empty = compact('planning', { plannedSessions: [], placements: [] });
        expect(empty).toContain('no session or rest day planned for 2026-11-20');
        const failed = renderLedgerExportCompact(buildLedgerExport({ ...input('planning', { plannedSessions: [], placements: [] }),
            sources: { external_plan_schedule: { state: 'unavailable', readAt: null, reason: 'as_of_date_in_past' } } }));
        expect(failed).toContain('planned schedule: unavailable (as_of_date_in_past)');
        expect(failed).not.toContain('no session or rest day planned');
    });

    it('escapes hostile text once and redacts identities in planned and performed lines', () => {
        const hostile = `# a | b ${FAKE_USER_ID} ${FAKE_EMAIL}`;
        const rows = plannedRows().map(row => (row.kind === 'session' ? { ...row, prescription: [hostile] } : row));
        const records = fullRecords();
        const performedOccurrences = records.performedOccurrences!.map(row => ({ ...row, exerciseSets: { value: [hostile] } }));
        const ledger = buildLedgerExport(fullInput({ records: { ...records, plannedSessions: rows, performedOccurrences } }));
        for (const part of [ledger.coachingHistory.plannedSessions, ledger.facts.performedTraining]) {
            const json = JSON.stringify(part);
            expect(json).toContain('[redacted]');
            expect(json).not.toContain(FAKE_USER_ID);
            expect(json).not.toContain(FAKE_EMAIL);
        }
        const out = renderLedgerExportCompact(ledger);
        expect(out).toContain('a &#124; b');
        expect(out).not.toContain(FAKE_USER_ID);
        expect(out).not.toContain('&#38;#124;');
    });

    const moved = () => plannedRows().map(row => (row.kind === 'session' && row.sessionId === 's3'
        ? { ...row, date: '2026-11-23' } : row));
    const unmeasured = (records: Partial<LedgerExportRecords>) => renderLedgerExportCompact(buildLedgerExport({
        ...input('planning', records), sources: { external_plan_schedule: { state: 'unavailable', readAt: null } } }));

    it('does not call a session planned on another date outside the schedule', () => {
        const rows = plannedRows().map(row => (row.kind === 'session' && row.sessionId === 's3' ? { ...row, date: '2026-11-20' } : row));
        const out = compact('planning', { plannedSessions: rows });
        expect(out).not.toContain('outside the schedule');
        expect(count(out, 'plan-1@2:s3')).toBe(1);
    });

    it('prints a disagreeing stored placement when the schedule is not measured', () => {
        expect(count(unmeasured({ plannedSessions: moved() }), 'plan-1@2:s3')).toBe(2);
        const past = moved().map(row => (row.kind === 'session' && row.sessionId === 's4' ? { ...row, date: '2026-11-24' } : row));
        const placements = fullRecords().placements!.map(row => ({ ...row, assignments: row.assignments.map(item => (
            item.sessionId === 's4' ? { ...item, date: '2026-11-17' } : item)) }));
        expect(unmeasured({ plannedSessions: past, placements })).toContain('#### plan-1@2:s4 (2026-11-17)');
    });

    it('prints a planned row once when its stored placement lies in the past', () => {
        const placements = fullRecords().placements!.map(row => ({ ...row, assignments: row.assignments.map(item => (
            item.sessionId === 's3' ? { ...item, date: '2026-11-19' } : item)) }));
        const ledger = buildLedgerExport({ ...input('morning', { plannedSessions: moved(), placements }),
            sources: { external_plan_schedule: { state: 'unavailable', readAt: null } } });
        const out = renderLedgerExportCompact(ledger);
        expect(out).toContain('#### plan-1@2:s3 (2026-11-19)');
        expect(out).not.toContain('### plannedSessions');
        expect(count(out, 'plan-1@2:s3')).toBe(2);
    });

    it('keeps rest days apart from a session whose id looks like one', () => {
        const rows = plannedRows().map(row => (row.kind === 'session' && row.sessionId === 's3'
            ? { ...row, sessionId: 'rest:2026-11-21' } : row));
        const ids = buildLedgerExport(input('planning', { plannedSessions: rows })).coachingHistory.plannedSessions.items.map(row => row.id);
        expect(new Set(ids).size).toBe(ids.length);
    });

    it('names an unreadable placement history on the planned block', () => {
        const ledger = buildLedgerExport(input());
        const row = ledger.coachingHistory.placements.items.find(item => item.id === 'plan-1@2:s3')!;
        const block = () => renderLedgerExportCompact(ledger).split('Tempo intervals [key]')[1].split('## Sources')[0];
        expect(block()).not.toContain('statusHistory');
        row.fields.statusHistory = { value: null, source: 'adaptive', state: 'unavailable' };
        expect(block()).toContain('statusHistory (unavailable');
    });

    it('keeps the header of a revision only the schedule refers to', () => {
        const rows = plannedRows().map(row => ({ ...row, revision: 1 }));
        for (const purpose of ['planning', 'morning'] as const) {
            const records = { plannedSessions: rows, placements: [], plannedToPerformed: [], choiceOverrides: [] };
            expect(buildLedgerExport(input(purpose, records)).coachingHistory.planRevisions.items.map(row => row.id)).toContain('plan-1@1');
            expect(compact(purpose, records)).toContain('#### plan-1@1');
        }
    });

    it('appears in the verbose renderer', () => {
        expect(renderLedgerExport(buildLedgerExport(input()))).toContain('### plannedSessions');
    });
});

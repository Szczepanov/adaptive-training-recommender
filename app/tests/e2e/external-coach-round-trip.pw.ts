import { readFile } from 'node:fs/promises';
import type { LedgerExport } from '../../src/ledger/export/schema';
import { expect, test } from './support/test';
import { provisionAthlete, seedEngineModePreferences, seedRecoverySnapshot, signInThroughUi } from './support/athlete';
import { seedExternalPlanningMode } from './support/externalPlan';
import {
  awaitPerformedOccurrences,
  buildV5Plan,
  buildV6Plan,
  checkIn,
  checkInLedgerMode,
  coachSession,
  executionRow,
  exportLedgerJson,
  finishStrength,
  ledgerPlanningBrief,
  planningBrief,
  previewPlan,
  readCollection,
  readDocument,
  readPerformedOccurrences,
  seedActivityForExecution,
  seedLedgerModePreferences,
  strengthDefinition,
  terminalExecution,
} from './support/roundTrip';
import type { SessionEntry } from '../../src/sessions/models';
import { addDaysToLocalDateString } from '../../src/utils/localDate';
import { parseDailyRecommendation } from '../../src/persistence/parsers/trainingHistory';
import { openMoreDestination } from './support/navigation';

test('a validated v6 coach plan completes and Garmin enriches the same next-brief occurrence (V10)', async ({ page }) => {
  const athlete = await provisionAthlete();
  const today = await seedRecoverySnapshot(athlete);
  const plan = buildV6Plan(today);
  await seedExternalPlanningMode(athlete);
  await seedEngineModePreferences(athlete, today);
  await signInThroughUi(page, athlete);
  expect(await planningBrief(page)).toContain('## External-plan execution round trip');
  await previewPlan(page, plan);
  await page.getByText('Need the prompt template for your AI?').click();
  await expect(page.locator('.external-import-prompt-text')).toContainText('adaptive-training-recommender/external-plan@6');
  await page.getByRole('button', { name: 'Import this plan' }).click();
  await expect(page.getByRole('heading', { name: `This week in ${plan.title}` })).toBeVisible();
  await checkIn(page);
  await page.getByRole('button', { name: `Start ${plan.sessions[0].title}`, exact: true }).click();
  await finishStrength(page);
  const execution = await terminalExecution(athlete);
  expect(execution.sessionSource).toMatchObject({ kind: 'external_plan', planId: plan.planId, revision: 1, sessionId: 'session-today' });
  let text = await planningBrief(page);
  const [performed] = await awaitPerformedOccurrences(athlete, today, 1);
  expect(text).toContain(executionRow(today, plan, execution, performed.performedOccurrenceId));
  const activityId = await seedActivityForExecution(athlete, execution);
  await openMoreDestination(page, /Data/);
  await page.getByRole('button', { name: 'Activities', exact: true }).click();
  // .env.e2e enables the canonical Activities read model, so opening Activities already
  // sweeps; calling the window loader directly additionally pins the sweep to this date
  // window without fabricating linkage.
  const windowResult = await page.evaluate(async ({ userId, today, through }) => {
    const modulePath = '/src/training-occurrence/canonicalActivitiesWindow.ts';
    const { loadCanonicalActivitiesWindow } = await import(/* @vite-ignore */ modulePath);
    return loadCanonicalActivitiesWindow(userId, today, through);
  }, { userId: athlete.userId, today, through: addDaysToLocalDateString(today, 1) });
  expect(windowResult).toMatchObject({ status: 'available', reconciliationSweep: 'completed' });
  await expect.poll(async () => (await readPerformedOccurrences(athlete, today)).map(item => ({ id: item.performedOccurrenceId, refs: item.sourceRefs }))).toEqual([
    { id: performed.performedOccurrenceId, refs: expect.arrayContaining([
      expect.objectContaining({ kind: 'structured_execution', executionId: execution.executionId }),
      expect.objectContaining({ kind: 'provider_activity', activityId }),
    ]) },
  ]);
  text = await planningBrief(page);
  expect(text).toContain(executionRow(today, plan, execution, performed.performedOccurrenceId));
  const completedSection = text.split('Completed training (canonical performed occurrences)')[1]?.split('\n## ')[0];
  expect(completedSection).toBeDefined();
  expect(completedSection?.split('\n').filter(row => row.startsWith('| ') && row.includes(today))).toHaveLength(1);
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export ledger (JSON)', exact: true }).click();
  const download = await downloading;
  const ledger: LedgerExport = JSON.parse(await readFile((await download.path())!, 'utf8'));
  expect(ledger.facts.performedTraining.items).toHaveLength(1);
  expect(ledger.coachingHistory.plannedToPerformed.state).toBe('measured');
  expect(ledger.coachingHistory.plannedToPerformed.items).toHaveLength(1);
  expect(ledger.coachingHistory.plannedToPerformed.items[0].fields).toMatchObject({
    planId: { value: plan.planId }, sessionId: { value: 'session-today' },
    performedOccurrenceRef: { value: performed.performedOccurrenceId },
  });
});

test('V12 abandoned external execution retains logged evidence and exact next-brief ids', async ({ page }) => {
  const athlete = await provisionAthlete();
  const today = await seedRecoverySnapshot(athlete);
  const plan = buildV6Plan(today);
  await seedExternalPlanningMode(athlete);
  await seedEngineModePreferences(athlete, today);
  await signInThroughUi(page, athlete);
  await previewPlan(page, plan);
  await page.getByRole('button', { name: 'Import this plan' }).click();
  await expect(page.getByRole('heading', { name: `This week in ${plan.title}` })).toBeVisible();
  await checkIn(page);
  await page.getByRole('button', { name: `Start ${plan.sessions[0].title}`, exact: true }).click();
  await finishStrength(page, true);
  const execution = await terminalExecution(athlete, 'abandoned');
  const entries = await readCollection<SessionEntry>(athlete, `session_executions/${execution.executionId}/entries`);
  expect(entries).toHaveLength(1);
  expect(entries[0].payload).toMatchObject({ kind: 'repetition', isWarmup: false });
  const recommendation = await readDocument(athlete, `daily_recommendations/${today}`);
  expect(parseDailyRecommendation(recommendation, `users/${athlete.userId}/daily_recommendations/${today}`)).toMatchObject({ status: 'AVAILABLE' });
  expect(await planningBrief(page)).toContain(executionRow(today, plan, execution));
});

test('ledger mode exports, imports external-plan@6 with reducedDefinition, executes offline, and re-exports executedDefinition (P2-7)', async ({ page, context }) => {
  const athlete = await provisionAthlete();
  const today = await seedRecoverySnapshot(athlete);
  await seedLedgerModePreferences(athlete, today);
  await seedExternalPlanningMode(athlete);

  const reducedDefinition = {
    ...structuredClone(strengthDefinition),
    title: 'E2E coach strength (Reduced)',
    summary: 'Reduced maintenance strength.',
    duration: { min: 15, max: 25 },
    blocks: structuredClone(strengthDefinition.blocks.slice(0, 2)),
  };
  const session = coachSession(today, {
    scaling: {
      reducible: true,
      reducedSummary: 'Cut volume in half.',
      reducedDefinition,
    },
  });
  const plan = buildV6Plan(today, { sessions: [session] });

  await signInThroughUi(page, athlete);

  // 1. Export the ledger before importing.
  const initialBrief = await ledgerPlanningBrief(page);
  expect(initialBrief).toContain('schema: ledger-export-v1');
  const initialLedger = await exportLedgerJson(page);
  expect(initialLedger.facts.performedTraining.items).toHaveLength(0);

  // 2. Import an external-plan@6 plan containing scaling.reducedDefinition.
  await previewPlan(page, plan);
  await page.getByRole('button', { name: 'Import this plan' }).click();
  await expect(page.getByRole('heading', { name: `This week in ${plan.title}` })).toBeVisible();

  // 3. Check in and execute the reduced session offline through LedgerTodayCard.
  await checkInLedgerMode(page);
  await page.getByRole('button', { name: `Start reduced version of ${session.title}`, exact: true }).click();
  await expect(page).toHaveURL(/\?screen=sessions$/);
  await expect(page.getByRole('button', { name: 'Log repetition set' })).toBeVisible();

  await context.setOffline(true);
  await page.getByLabel('Warm-up').uncheck();
  await page.getByRole('button', { name: 'Log repetition set' }).click();
  await expect(page.locator('.entry-row')).toHaveCount(1);
  await expect(page.locator('.sync-pill')).toHaveText('queued');

  await context.setOffline(false);
  await expect(page.locator('.sync-pill')).toHaveText('synced', { timeout: 30_000 });
  await page.getByRole('button', { name: /Finish Session \(/ }).click();
  await page.getByRole('button', { name: 'Finish & Save Session', exact: true }).click();
  await expect(page).toHaveURL(/\?screen=home$/);

  const execution = await terminalExecution(athlete);
  expect(execution.sessionSource).toMatchObject({ kind: 'external_plan', planId: plan.planId, revision: 1, sessionId: 'session-today' });
  expect(execution.executedDefinition).toBe('reduced');

  const [performed] = await awaitPerformedOccurrences(athlete, today, 1);

  // 4. Re-export the ledger and verify performed occurrence + executedDefinition.
  await ledgerPlanningBrief(page);
  const reexported = await exportLedgerJson(page);
  expect(reexported.facts.performedTraining.items).toHaveLength(1);
  expect(reexported.facts.performedTraining.items[0].id).toBe(performed.performedOccurrenceId);
  expect(reexported.facts.performedTraining.items[0].fields.executedDefinitions.value).toEqual([
    { executionId: execution.executionId, executedDefinition: 'reduced' },
  ]);
  expect(reexported.coachingHistory.plannedToPerformed.items[0].fields).toMatchObject({
    planId: { value: plan.planId },
    sessionId: { value: 'session-today' },
    performedOccurrenceRef: { value: performed.performedOccurrenceId },
  });
});

test('v5 compatibility: external-plan@5 imports, executes, and exports in ledger mode', async ({ page }) => {
  const athlete = await provisionAthlete();
  const today = await seedRecoverySnapshot(athlete);
  await seedLedgerModePreferences(athlete, today);
  await seedExternalPlanningMode(athlete);
  const plan = buildV5Plan(today);

  await signInThroughUi(page, athlete);
  await previewPlan(page, plan);
  await page.getByRole('button', { name: 'Import this plan' }).click();
  await expect(page.getByRole('heading', { name: `This week in ${plan.title}` })).toBeVisible();

  await checkInLedgerMode(page);
  await page.getByRole('button', { name: `Start ${plan.sessions[0].title}`, exact: true }).click();
  await finishStrength(page);

  const execution = await terminalExecution(athlete);
  expect(execution.sessionSource).toMatchObject({ kind: 'external_plan', planId: plan.planId, revision: 1, sessionId: 'session-today' });
  expect(execution.executedDefinition).toBe('authored');

  const [performed] = await awaitPerformedOccurrences(athlete, today, 1);
  await ledgerPlanningBrief(page);
  const ledger = await exportLedgerJson(page);
  expect(ledger.facts.performedTraining.items).toHaveLength(1);
  expect(ledger.facts.performedTraining.items[0].id).toBe(performed.performedOccurrenceId);
  expect(ledger.facts.performedTraining.items[0].fields.executedDefinitions.value).toEqual([
    { executionId: execution.executionId, executedDefinition: 'authored' },
  ]);
});

test('a freshly imported, untouched plan exports its upcoming session with the planned load', async ({ page }) => {
  const athlete = await provisionAthlete();
  const today = await seedRecoverySnapshot(athlete);
  await seedLedgerModePreferences(athlete, today);
  await seedExternalPlanningMode(athlete);

  const definition = structuredClone(strengthDefinition);
  const squat = definition.blocks.flatMap(block => block.steps).find(step => step.id === 'step-str-1')!;
  squat.load = { kind: 'mass', kg: 117.5 };
  const upcoming = coachSession(today, {
    id: 'session-next-week', title: 'E2E next week strength', definition,
    placement: { ...coachSession(today).placement, week: 2 },
  });
  const plan = buildV6Plan(today, { sessions: [coachSession(today), upcoming] });
  const nextDate = addDaysToLocalDateString(today, 7);

  await signInThroughUi(page, athlete);
  await previewPlan(page, plan);
  await page.getByRole('button', { name: 'Import this plan' }).click();
  await expect(page.getByRole('heading', { name: `This week in ${plan.title}` })).toBeVisible();

  const text = await ledgerPlanningBrief(page);
  expect(text).toContain(`${today} ${plan.sessions[0].title}`);
  expect(text).toContain(`${nextDate} ${upcoming.title}`);
  expect(text).toMatch(/Back Squat: 3×5(–5)? @ 117\.5 kg/);
  const ledger = await exportLedgerJson(page);
  expect(ledger.coachingHistory.placements.items).toHaveLength(0);
  expect(ledger.coachingHistory.plannedSessions.state).toBe('measured');
  expect(ledger.coachingHistory.plannedSessions.items.map(row => row.fields.sessionId.value))
    .toEqual(['session-today', 'session-next-week']);
});

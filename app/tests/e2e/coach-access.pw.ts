import type { Page } from '@playwright/test';
import type { PlacementMeta } from '../../src/planShift/placementMeta';
import { resolvePlacement } from '../../src/engine/externalPlacement';
import type { ExternalPlanPlacement, ExternalTrainingPlan } from '../../src/engine/models';
import type { ExternalTrainingPlanV6 } from '../../src/sessions/externalPlanV6';
import { addDaysToLocalDateString as plus, getLocalDateString } from '../../src/utils/localDate';
import { completeTypicalCheckin, provisionAthlete, signInThroughUi, submitTypicalCheckin, type E2EAthlete } from './support/athlete';
import { ATHLETE_NAME, COACH_NAME, openAthlete, openCoachDevice, planAround, seedCoachedAthlete, seedCoachMove, seedRawPreferences, signInToHome, skipStartupCheckin } from './support/coaching';
import { mondayOfWeek } from './support/externalPlan';
import { openMoreDestination } from './support/navigation';
import { buildV6Plan, readCollection, readDocument, readExecutions, seedExternalPlanRevision, seedLedgerModePreferences } from './support/roundTrip';
import { expect, test } from './support/test';

// ADR-0055: two people on two devices. Every account and name here is invented.
test.describe.configure({ timeout: 120_000 });

/** The dates the athlete is shown for one revision. */
async function shownDates(athlete: E2EAthlete, planId: string, revision = 1): Promise<Record<string, string>> {
  const path = `external_plans/${planId}/revisions/${revision}`;
  const plan = await readDocument<ExternalTrainingPlanV6>(athlete, path);
  if (!plan) return {};
  const overlay = await readDocument<ExternalPlanPlacement>(athlete, `${path}/placement/current`);
  return Object.fromEntries(resolvePlacement(plan as unknown as ExternalTrainingPlan, overlay ?? null)
    .filter(item => item.status !== 'dropped').map(item => [item.session.id, item.date]));
}

test('a new athlete accepts an invite, the coach sets everything up, and the athlete starts training', async ({ page, browser }, testInfo) => {
  const today = getLocalDateString();
  const { page: coachPage } = await openCoachDevice(browser);
  await coachPage.getByRole('button', { name: 'Invite athlete' }).click();
  await coachPage.getByLabel('Your name, as the athlete will see it').fill(COACH_NAME);
  await coachPage.getByRole('button', { name: 'Create invite' }).click();
  const link = await coachPage.getByRole('textbox', { name: 'Invite link' }).inputValue();
  await coachPage.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
  await expect(coachPage.getByText(/^Waiting, expires/)).toBeVisible();

  const email = `e2e-${crypto.randomUUID()}@example.test`;
  const password = 'E2ePassword!42';
  await page.goto(link);
  await page.getByRole('tab', { name: 'Create Account' }).click();
  await page.getByPlaceholder('Email address').fill(email);
  await page.getByPlaceholder('Password', { exact: true }).fill(password);
  await page.getByPlaceholder('Confirm password').fill(password);
  await page.getByRole('button', { name: 'Create Account', exact: true }).click();
  await expect(page.getByRole('heading', { name: `${COACH_NAME} wants to coach you.` })).toBeVisible({ timeout: 15_000 });
  await page.getByLabel('The name your coach will see').fill(ATHLETE_NAME);
  await page.getByRole('button', { name: 'Accept', exact: true }).click();
  const checkin = page.getByRole('heading', { name: 'Check-in', exact: true });
  await expect(checkin).toBeVisible({ timeout: 15_000 });
  expect(page.url()).not.toContain('invite=');
  await skipStartupCheckin(page);
  await expect(page.getByRole('heading', { name: 'No plan yet' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Check in first', exact: true })).toBeVisible();
  await page.bringToFront();
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(checkin).toBeVisible();
  await skipStartupCheckin(page);
  await page.reload();
  await expect(checkin).toBeVisible({ timeout: 15_000 });
  await page.screenshot({ path: testInfo.outputPath('desktop-checkin-on-open.png') });
  const desktopViewport = page.viewportSize()!;
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: testInfo.outputPath('mobile-checkin-on-open.png') });
  await page.setViewportSize(desktopViewport);

  await skipStartupCheckin(page);
  const reminder = page.getByRole('button', { name: 'Check in first', exact: true });
  await expect(reminder).toBeVisible();
  const secondTab = await page.context().newPage();
  await secondTab.goto('/');
  await expect(secondTab.getByRole('heading', { name: 'Check-in', exact: true })).toBeVisible({ timeout: 15_000 });
  await submitTypicalCheckin(secondTab);
  await expect(secondTab.getByRole('heading', { name: 'No plan yet' })).toBeVisible();
  await secondTab.close();
  await page.bringToFront();
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(reminder).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'No plan yet' })).toBeVisible();
  const recomposedOnReopen = await page.evaluate(async () => {
    const moduleUrl = '/src/engine/composer.ts';
    const { decisionComposer } = await import(moduleUrl) as typeof import('../../src/engine/composer');
    const compose = decisionComposer.composeDailyDecisionInput;
    let recomposed = false;
    decisionComposer.composeDailyDecisionInput = (...args) => {
      recomposed = true;
      return compose.apply(decisionComposer, args);
    };
    try {
      document.dispatchEvent(new Event('visibilitychange'));
      return recomposed;
    } finally {
      decisionComposer.composeDailyDecisionInput = compose;
    }
  });
  expect(recomposedOnReopen).toBe(false);

  await coachPage.getByRole('button', { name: 'Home', exact: true }).click();
  await openMoreDestination(coachPage, /My athletes/);
  await openAthlete(coachPage);
  await coachPage.getByRole('button', { name: /Add.*Goal/ }).first().click();
  const goal = coachPage.getByRole('dialog', { name: 'Add New Goal' });
  await goal.getByRole('textbox').first().fill('Invented strength goal');
  await goal.getByRole('button', { name: 'Create Goal' }).click();
  await expect(coachPage.getByText('Invented strength goal')).toBeVisible();

  const maxes = coachPage.getByRole('region', { name: 'Maxes' });
  await maxes.getByRole('spinbutton').first().fill('100');
  await maxes.getByRole('button', { name: 'Save maxes' }).click();
  await expect(maxes.getByText('Saved.')).toBeVisible();

  const schedule = coachPage.getByRole('region', { name: 'Automatic shift' });
  await schedule.getByLabel('Move missed sessions to later days automatically').check();
  await schedule.getByLabel('Sunday').uncheck();
  await schedule.getByRole('button', { name: 'Save schedule' }).click();
  await expect(schedule.getByText('Saved.')).toBeVisible();

  await coachPage.getByRole('tab', { name: 'Plan' }).click();
  await coachPage.getByRole('button', { name: 'New plan' }).click();
  await coachPage.getByLabel('Plan title').fill('Invented block');
  await coachPage.getByLabel('Start date (a Monday)').fill(mondayOfWeek(today));
  await coachPage.getByRole('button', { name: 'Add sessions' }).click();
  for (const [date, title] of [[today, 'Session today'], [plus(today, 1), 'Session tomorrow']]) {
    await coachPage.getByRole('button', { name: new RegExp(`^Add session on .*${date}$`) }).click();
    const dialog = coachPage.getByRole('dialog', { name: 'Add session' });
    await dialog.getByLabel('Session title').fill(title);
    await dialog.getByRole('button', { name: 'Save session' }).click();
    await expect(dialog).toHaveCount(0);
  }
  await coachPage.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(coachPage.getByText('Plan published.')).toBeVisible();

  await page.reload();
  const card = page.getByRole('region', { name: "Today's training plan" });
  await expect(card.getByText('Session today').first()).toBeVisible({ timeout: 15_000 });
  await page.getByRole('button', { name: /^Tomorrow .*Lift/ }).click();
  await expect(page.getByRole('heading', { name: 'Session tomorrow' })).toBeVisible();
  await expect(page.getByText('Your coach updated your plan.')).toBeVisible();
  await page.getByRole('button', { name: 'Start Session today', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Abandon', exact: true })).toBeVisible();
});

test('missed sessions move when the athlete opens the app, and "I did it" moves them back', async ({ page }) => {
  const today = getLocalDateString();
  const athlete = await provisionAthlete();
  const plan = planAround(today, { a: -1, b: 1, c: 3 });
  await seedCoachedAthlete(athlete, plan, today, { coach: await provisionAthlete() });

  await signInToHome(page, athlete);
  await expect(page.getByText(/ was missed, so your plan moved\./)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Start Session a', exact: true })).toBeVisible();
  const moved = await shownDates(athlete, plan.planId);
  expect(moved.a).toBe(today);
  expect(moved.b > plus(today, 0)).toBe(true);

  await page.getByRole('button', { name: 'I did it', exact: true }).click();
  await expect.poll(() => shownDates(athlete, plan.planId)).toEqual({ a: plus(today, -1), b: plus(today, 1), c: plus(today, 3) });
  await expect(page.getByText(/so your plan moved/)).toHaveCount(0);
  await page.reload();
  await skipStartupCheckin(page);
  await expect(page.getByText(/so your plan moved/)).toHaveCount(0);
});

/** Phone width: nothing may scroll sideways on the screen that is open now, also with a wide system font. */
async function expectFitsPhone(page: Page): Promise<void> {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.addStyleTag({ content: '* { font-family: "DejaVu Sans", Verdana, sans-serif !important; }' });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
}

test('the coach edits a shifted plan and the athlete’s dates do not jump back', async ({ page, browser }) => {
  const today = getLocalDateString();
  const [athlete, coach] = [await provisionAthlete(), await provisionAthlete()];
  const plan = planAround(today, { a: -1, b: 0, c: 1 });
  await seedCoachedAthlete(athlete, plan, today, { coach });
  await signInToHome(page, athlete);
  await expect(page.getByText(/so your plan moved/)).toBeVisible();
  const shifted = await shownDates(athlete, plan.planId);
  expect(shifted).not.toEqual({ a: plus(today, -1), b: today, c: plus(today, 1) });

  const { page: coachPage } = await openCoachDevice(browser, coach);
  await openAthlete(coachPage, 'Plan');
  await coachPage.getByRole('button', { name: 'Edit plan' }).click();
  // Keyboard: Escape asks before dropping changes, and focus returns to where the coach was.
  const edit = coachPage.getByRole('button', { name: 'Edit Session c' });
  const dialog = coachPage.getByRole('dialog', { name: 'Edit session' });
  await expectFitsPhone(coachPage);
  await edit.click();
  await expectFitsPhone(coachPage);
  await dialog.getByLabel('Session title').fill('Dropped');
  await coachPage.keyboard.press('Escape');
  await coachPage.getByRole('dialog', { name: 'Discard session changes?' }).getByRole('button', { name: 'Discard' }).click();
  await expect(edit).toBeFocused();
  await edit.click();
  await dialog.getByLabel('Session title').fill('Session c, edited');
  await dialog.getByRole('button', { name: 'Save session' }).click();
  await coachPage.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(coachPage.getByText('Plan published.')).toBeVisible();
  await expectFitsPhone(coachPage);

  expect(await shownDates(athlete, plan.planId, 2)).toEqual(shifted);
  await page.reload();
  await skipStartupCheckin(page);
  await expect(page.getByRole('button', { name: 'Start Session a', exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText('Your coach updated your plan.')).toBeVisible();
  await expectFitsPhone(page);
});

test('after a long gap the plan is paused until the coach restarts it', async ({ page, browser }) => {
  const today = getLocalDateString();
  const [athlete, coach] = [await provisionAthlete(), await provisionAthlete()];
  const plan = planAround(today, { a: -8, b: -6, c: 2 }, 6);
  await seedCoachedAthlete(athlete, plan, today, { coach });
  await signInToHome(page, athlete);
  await expect(page.getByText('Your plan is paused. Your coach will restart it.')).toBeVisible();

  const { page: coachPage } = await openCoachDevice(browser, coach);
  await expect(coachPage.getByText('Plan paused, needs you')).toBeVisible();
  await openAthlete(coachPage, 'Plan');
  await coachPage.getByRole('button', { name: 'Restart plan' }).click();
  await expect(coachPage.getByText(`Plan restarted from ${today}.`)).toBeVisible();

  await page.reload();
  await skipStartupCheckin(page);
  await expect(page.getByRole('button', { name: 'Start Session a', exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(/Your plan is paused/)).toHaveCount(0);
});

test('when the athlete removes access, the coach’s next action fails and the screen clears', async ({ page, browser }) => {
  const today = getLocalDateString();
  const [athlete, coach] = [await provisionAthlete(), await provisionAthlete()];
  await seedCoachedAthlete(athlete, planAround(today, { a: 0, b: 2 }), today, { coach });
  const { page: coachPage } = await openCoachDevice(browser, coach);
  await openAthlete(coachPage);
  const schedule = coachPage.getByRole('region', { name: 'Automatic shift' });
  await schedule.getByLabel('Sunday').uncheck();

  // Leaving with unsaved changes asks first, from the menu and with browser Back.
  const discard = coachPage.getByRole('dialog', { name: 'Discard changes?' });
  await coachPage.getByRole('button', { name: 'Home', exact: true }).click();
  await discard.getByRole('button', { name: 'Cancel' }).click();
  await coachPage.goBack();
  await expect(discard).toBeVisible();
  await coachPage.keyboard.press('Escape');
  await expect(discard).toHaveCount(0);
  await expect(schedule.getByLabel('Sunday')).not.toBeChecked();

  await signInToHome(page, athlete);
  await openMoreDestination(page, /Coach Preferences/);
  const section = page.locator('details, section').filter({ has: page.locator('#preferences-coach-title') }).last();
  await section.locator('#preferences-coach-title').click();
  await page.getByRole('button', { name: `Remove access for ${COACH_NAME}` }).click();
  await page.getByRole('dialog', { name: 'Remove access?' }).getByRole('button', { name: 'Remove access' }).click();
  await expect(page.getByText('You have no coach.')).toBeVisible();

  await schedule.getByRole('button', { name: 'Save schedule' }).click();
  await expect(coachPage.getByRole('heading', { name: 'Access ended' })).toBeVisible();
  await expect(coachPage.getByText(ATHLETE_NAME)).toHaveCount(0);
  expect(await readCollection(athlete, 'coach_changes')).toEqual([]);
  const settings = await readDocument<{ trainingDays: string[] }>(athlete, 'coaching_settings/profile');
  expect(settings?.trainingDays).toContain('sunday');
});

test('unreadable values cannot hide "Remove access", and the athlete can reset them', async ({ page }, testInfo) => {
  const today = getLocalDateString();
  const athlete = await provisionAthlete();
  await seedCoachedAthlete(athlete, planAround(today, { a: 0 }), today, { coach: await provisionAthlete() });
  await seedRawPreferences(athlete, { performanceProfile: { weightMeasuredAt: 5, targetSources: { weightKg: 'coach' } } });
  await signInToHome(page, athlete);
  await openMoreDestination(page, /Coach Preferences/);

  const reset = page.getByRole('button', { name: 'Reset unreadable values' });
  await expect(reset).toBeVisible();
  await page.locator('#preferences-coach-title').click();
  await expect(page.getByRole('button', { name: `Remove access for ${COACH_NAME}` })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('desktop.png'), fullPage: true });
  await expectFitsPhone(page);
  await page.screenshot({ path: testInfo.outputPath('phone.png'), fullPage: true });
  await reset.click();
  await page.getByRole('dialog', { name: 'Reset unreadable values' }).getByRole('button', { name: 'Reset', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Save Preferences' })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('after-phone.png'), fullPage: true });
});

test('a screen opened before the plan moved cannot start the session on its old date', async ({ page }) => {
  const today = getLocalDateString();
  const athlete = await provisionAthlete();
  const plan = planAround(today, { a: 0, b: 2 });
  await seedCoachedAthlete(athlete, plan, today, { coach: await provisionAthlete() });
  await signInToHome(page, athlete);
  const start = page.getByRole('button', { name: 'Start Session a', exact: true });
  await expect(start).toBeVisible();
  await seedCoachMove(athlete, { userId: athlete.userId, planId: plan.planId, revision: 1, updatedAt: new Date().toISOString(),
    assignments: [{ sessionId: 'a', date: plus(today, 1), status: 'moved' }] });

  await start.click();
  await expect(page.getByText('Your plan just changed. Here are the new dates.')).toBeVisible();
  await expect(start).toHaveCount(0);
  expect((await readExecutions(athlete)).filter(item => item.state === 'in_progress')).toEqual([]);
});

test('an unfinished check-in does not interrupt an active workout when the app reopens', async ({ page }) => {
  const today = getLocalDateString();
  const athlete = await provisionAthlete();
  await seedCoachedAthlete(athlete, planAround(today, { a: 0 }), today, { coach: await provisionAthlete() });
  await signInToHome(page, athlete);
  await page.getByRole('button', { name: 'Start Session a', exact: true }).click();
  const abandon = page.getByRole('button', { name: 'Abandon', exact: true });
  await expect(abandon).toBeVisible();
  await page.reload();
  await expect(abandon).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('heading', { name: 'Check-in', exact: true })).toHaveCount(0);

  await page.goBack();
  const resume = page.getByRole('button', { name: 'Resume session', exact: true });
  await expect(resume).toBeVisible();
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(resume).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Check-in', exact: true })).toHaveCount(0);
});

test('an account with no coach and no shift behaves as before', async ({ page }) => {
  const today = getLocalDateString();
  const athlete = await provisionAthlete();
  const plan = planAround(today, { a: -1, b: 0 });
  await seedLedgerModePreferences(athlete, today);
  await seedExternalPlanRevision(athlete, buildV6Plan(today, { ...plan }), plan.startDate);

  // Still asked for a check-in first, and a missed session stays where it was.
  await signInThroughUi(page, athlete);
  await completeTypicalCheckin(page, athlete, today);
  await expect(page.getByRole('button', { name: 'Start Session b', exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Plan update' })).toHaveCount(0);
  const path = `external_plans/${plan.planId}/revisions/1`;
  expect(await readDocument<ExternalPlanPlacement>(athlete, `${path}/placement/current`)).toBeUndefined();
  expect(await readDocument<PlacementMeta>(athlete, `${path}/placement_meta/current`)).toBeUndefined();
  expect(await readExecutions(athlete)).toEqual([]);
});

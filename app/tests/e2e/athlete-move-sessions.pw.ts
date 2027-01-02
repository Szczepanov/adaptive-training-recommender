import type { Locator, Page } from '@playwright/test';
import { expect, test } from './support/test';
import { provisionAthlete, seedRecoverySnapshot, signInThroughUi } from './support/athlete';
import { mondayOfWeek, weekdayOf } from './support/externalPlan';
import { buildV6Plan, checkInLedgerMode, coachSession, importPlan, readDocument, seedLedgerModePreferences } from './support/roundTrip';
import { addDaysToLocalDateString } from '../../src/utils/localDate';
import type { ExternalPlanPlacement } from '../../src/engine/models';

const day = (page: Page, date: string) => page.locator(`li[data-drop-date="${date}"]`);
const titlesOn = (page: Page, date: string) => day(page, date).locator('.external-week-title');

/** Drags a session's handle and releases it over the top or bottom part of a target. */
async function drag(page: Page, sessionId: string, target: Locator, edge: 'top' | 'bottom'): Promise<void> {
  const handle = page.locator(`li[data-drop-session="${sessionId}"] .external-week-drag`);
  await handle.scrollIntoViewIfNeeded();
  const from = (await handle.boundingBox())!;
  const to = (await target.boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, edge === 'top' ? to.y + 4 : to.y + to.height - 4, { steps: 8 });
  await page.mouse.up();
}

test('an athlete moves next Monday\'s sessions to today, orders them and starts one', async ({ page }) => {
  const athlete = await provisionAthlete();
  const today = await seedRecoverySnapshot(athlete);
  // On a Monday the next one is outside the seven days shown.
  test.skip(weekdayOf(today) === 'monday', 'Next Monday is not in the week shown on a Monday');
  await seedLedgerModePreferences(athlete, today);
  const monday = addDaysToLocalDateString(mondayOfWeek(today), 7);
  const session = (id: string, title: string) => coachSession(monday, {
    id, title, placement: { week: 1, preferredDay: 'monday', flexibility: 'preferred', ifMissed: 'carry_forward' },
  });
  const plan = buildV6Plan(monday, { sessions: [session('alpha', 'E2E Alpha'), session('beta', 'E2E Beta')] });

  await page.setViewportSize({ width: 1280, height: 900 });
  await signInThroughUi(page, athlete);
  await checkInLedgerMode(page);
  await importPlan(page, plan);
  await expect(titlesOn(page, monday)).toHaveText(['E2E Alpha', 'E2E Beta']);

  await page.getByRole('button', { name: 'Move E2E Alpha' }).click();
  const dialog = page.getByRole('dialog', { name: 'Move E2E Alpha' });
  await dialog.getByLabel('Day', { exact: true }).selectOption(today);
  await dialog.getByRole('button', { name: 'Save move' }).click();
  await expect(titlesOn(page, today)).toHaveText(['E2E Alpha']);
  await expect(page.getByRole('status').filter({ hasText: 'E2E Alpha moved to' })).toBeVisible();

  await drag(page, 'beta', day(page, today).locator('li[data-drop-session="alpha"]'), 'bottom');
  await expect(titlesOn(page, today)).toHaveText(['E2E Alpha', 'E2E Beta']);
  await drag(page, 'beta', day(page, today).locator('li[data-drop-session="alpha"]'), 'top');
  await expect(titlesOn(page, today)).toHaveText(['E2E Beta', 'E2E Alpha']);

  const path = `external_plans/${plan.planId}/revisions/1/placement/current`;
  await expect.poll(async () => (await readDocument<ExternalPlanPlacement>(athlete, path))?.assignments
    .map(item => [item.sessionId, item.date, item.dayOrder]).sort())
    .toEqual([['alpha', today, 2], ['beta', today, 1]]);

  // Phone width: days stack, nothing scrolls sideways and controls keep their touch size.
  await page.setViewportSize({ width: 390, height: 900 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  const move = (await page.getByRole('button', { name: 'Move E2E Beta' }).boundingBox())!;
  expect(move.height >= 44 && move.x + move.width <= 390).toBe(true);

  await page.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name: /Home/ }).click();
  const card = page.getByRole('region', { name: "Today's training plan" });
  await expect(card.getByRole('button', { name: /^Start E2E/ })).toHaveCount(2);
  await expect(card.getByRole('button', { name: /^Start E2E/ }).first()).toHaveAccessibleName('Start E2E Beta');
  await card.getByRole('button', { name: 'Start E2E Beta', exact: true }).click();
  await expect(page).toHaveURL(/\?screen=sessions$/);
});

import { expect, type Browser, type Page } from '@playwright/test';
import { Timestamp, doc, setDoc } from 'firebase/firestore';
import type { ExternalPlanPlacement } from '../../../src/engine/models';
import type { PlacementMeta } from '../../../src/planShift/placementMeta';
import type { ExternalPlanSessionV6, ExternalTrainingPlanV6 } from '../../../src/sessions/externalPlanV6';
import { addDaysToLocalDateString, getDayDiff } from '../../../src/utils/localDate';
import { provisionAthlete, submitSignInForm, type E2EAthlete } from './athlete';
import { seedWithRulesDisabled } from './emulator';
import { mondayOfWeek } from './externalPlan';
import { openMoreDestination } from './navigation';
import { buildV6Plan, coachSession, seedExternalPlanRevision, seedLedgerModePreferences, seedPlacement } from './roundTrip';

export const COACH_NAME = 'Coach Example';
export const ATHLETE_NAME = 'Athlete Example';

/** One session per entry, on `today` plus the given number of days. */
export function planAround(today: string, sessions: Record<string, number>, weekCount?: number): ExternalTrainingPlanV6 {
  const offsets = Object.values(sessions);
  const startDate = mondayOfWeek(addDaysToLocalDateString(today, Math.min(...offsets)));
  const list = Object.entries(sessions).map(([id, offset]): ExternalPlanSessionV6 => {
    const date = addDaysToLocalDateString(today, offset);
    const { placement, ...session } = coachSession(date, { id, title: `Session ${id}` });
    const week = Math.floor(getDayDiff(date, startDate) / 7) + 1;
    return { ...session, placement: { ...placement, week, flexibility: 'preferred', ifMissed: 'carry_forward' } };
  });
  const lastWeek = Math.max(...list.map(session => session.placement.week));
  return buildV6Plan(today, { planId: `e2e-coaching-${today}`, title: 'E2E coached block', startDate,
    weekCount: weekCount ?? lastWeek + 1, sessions: list });
}

export async function seedCoachedAthlete(athlete: E2EAthlete, plan: ExternalTrainingPlanV6, today: string,
  options: { coach?: E2EAthlete } = {}): Promise<void> {
  await seedLedgerModePreferences(athlete, today);
  await seedExternalPlanRevision(athlete, plan, plan.startDate);
  const now = Timestamp.now();
  await seedWithRulesDisabled(async db => {
    await setDoc(doc(db, 'users', athlete.userId, 'coaching_settings', 'profile'), {
      userId: athlete.userId, autoShiftEnabled: true,
      trainingDays: ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'], createdAt: now, updatedAt: now,
    });
    if (!options.coach) return;
    const inviteCode = 'a'.repeat(32 - 12) + athlete.userId.replace(/[^a-f0-9]/gi, '0').slice(0, 12).toLowerCase().padEnd(12, '0');
    await setDoc(doc(db, 'coach_invites', inviteCode), {
      coachUid: options.coach.userId, coachName: COACH_NAME, status: 'accepted', createdAt: now,
      expiresAt: Timestamp.fromMillis(now.toMillis() + 86_400_000), acceptedBy: athlete.userId, athleteName: ATHLETE_NAME,
    });
    await setDoc(doc(db, 'users', athlete.userId, 'coach_grants', options.coach.userId), {
      userId: athlete.userId, coachUid: options.coach.userId, coachName: COACH_NAME, status: 'active', consentVersion: 1,
      inviteCode, grantedAt: now, revokedAt: null, lastChangeId: null,
    });
  });
}

/** New dates saved by a coach on another device, with the record of who set them. */
export async function seedCoachMove(athlete: E2EAthlete, placement: ExternalPlanPlacement): Promise<void> {
  await seedPlacement(athlete, placement);
  const { planId, revision, updatedAt, assignments } = placement;
  const meta: PlacementMeta = { userId: athlete.userId, planId, revision, placementUpdatedAt: updatedAt,
    setBy: Object.fromEntries(assignments.map(item => [item.sessionId, 'coach' as const])) };
  await seedWithRulesDisabled(db => setDoc(doc(db, 'users', athlete.userId, 'external_plans', planId, 'revisions', String(revision), 'placement_meta', 'current'), meta));
}

/** Overwrites preference fields directly, as a client that skips the app's checks could. */
export async function seedRawPreferences(athlete: E2EAthlete, fields: Record<string, unknown>): Promise<void> {
  await seedWithRulesDisabled(db => setDoc(doc(db, 'users', athlete.userId, 'preferences', 'profile'), fields, { merge: true }));
}

/** A coach signed in on their own device, on the My athletes screen. */
export async function openCoachDevice(browser: Browser, coach?: E2EAthlete): Promise<{ page: Page; coach: E2EAthlete }> {
  const account = coach ?? await provisionAthlete();
  const page = await (await browser.newContext()).newPage();
  await page.goto('/?screen=coach');
  await submitSignInForm(page, account);
  await expect(page.getByRole('button', { name: 'Check-in', exact: true })).toBeVisible();
  const skip = page.getByRole('button', { name: 'Skip for now' });
  await skip.waitFor({ state: 'visible', timeout: 5_000 }).then(() => skip.click()).catch(() => undefined);
  await openMoreDestination(page, /My athletes/);
  await expect(page.getByRole('heading', { name: 'My athletes' })).toBeVisible();
  return { page, coach: account };
}

export async function openAthlete(page: Page, tab?: 'Plan' | 'Training'): Promise<void> {
  await page.getByRole('button', { name: `Open ${ATHLETE_NAME}` }).click();
  await expect(page.getByRole('heading', { name: `Coaching: ${ATHLETE_NAME}` })).toBeVisible();
  if (tab) await page.getByRole('tab', { name: tab }).click();
}

/** The coaching fixtures have no saved check-in. Skip this visit to work with the plan. */
export async function signInToHome(page: Page, athlete: E2EAthlete): Promise<void> {
  await page.goto('/');
  await submitSignInForm(page, athlete);
  await skipStartupCheckin(page);
}

export async function skipStartupCheckin(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Skip to Dashboard', exact: true }).click({ timeout: 15_000 });
  await expect(page.getByRole('region', { name: "Today's training plan" })).toBeVisible({ timeout: 15_000 });
}

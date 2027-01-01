import { doc, getDoc, setDoc } from 'firebase/firestore';
import { expect, test } from './support/test';
import { provisionAthlete, seedEngineModePreferences, signInThroughUi, type E2EAthlete } from './support/athlete';
import { inspectAthlete, seedWithRulesDisabled } from './support/emulator';
import { assertNoBodyHorizontalOverflow } from './support/mobileAssertions';
import { openMoreDestination } from './support/navigation';

const LIFT = 'conventional_deadlift';
const INPUT = 'Conventional Deadlift e1RM (kg)';

/** An athlete whose deadlift was derived from logged sets and whose squat predates provenance. */
async function seedEstimates(athlete: E2EAthlete): Promise<void> {
  await seedEngineModePreferences(athlete);
  const maxes = { [LIFT]: 187, front_squat: 120 };
  await seedWithRulesDisabled(db => setDoc(doc(db, 'users', athlete.userId, 'preferences', 'profile'), {
    engineRecommendationsEnabled: false,
    performanceProfile: {
      estimated1RmKg: maxes,
      strength: { estimated1RmKg: maxes },
      estimated1RmSources: { [LIFT]: { source: 'derived', computedAt: '2026-12-01T18:00:00.000Z' } },
    },
  }, { merge: true }));
}

async function storedMax(athlete: E2EAthlete, exerciseId: string) {
  const snapshot = await inspectAthlete(athlete, db => getDoc(doc(db, 'users', athlete.userId, 'preferences', 'profile')));
  const profile = snapshot.data()?.performanceProfile;
  return {
    legacy: profile?.estimated1RmKg?.[exerciseId] ?? null,
    strength: profile?.strength?.estimated1RmKg?.[exerciseId] ?? null,
    source: profile?.estimated1RmSources?.[exerciseId]?.source ?? null,
  };
}

// ADR-0021 D-1RMSRC: what the athlete types is theirs until they clear it.
test('a typed 1RM replaces an estimate, survives a reload and can be cleared again', async ({ page }) => {
  const athlete = await provisionAthlete();
  await seedEstimates(athlete);
  await signInThroughUi(page, athlete);
  await openMoreDestination(page, /Coach Preferences/);

  const targets = page.locator('#performance-targets-title');
  const deadlift = page.getByLabel(INPUT);
  const save = page.getByRole('button', { name: 'Save Preferences' });

  await targets.click();
  await expect(deadlift).toHaveValue('187');
  await expect(deadlift).toHaveAccessibleDescription('Estimated from logged sets.');

  await deadlift.fill('200');
  await expect(deadlift).toHaveValue('200');
  await deadlift.fill('0');
  await expect(deadlift).toHaveValue('200');
  await page.getByRole('button', { name: 'Keep this value for Front Squat e1RM' }).click();
  await expect(page.getByLabel('Front Squat e1RM (kg)', { exact: true })).toBeFocused();
  await save.click();
  await expect.poll(() => storedMax(athlete, LIFT)).toEqual({ legacy: 200, strength: 200, source: 'manual' });
  await expect.poll(() => storedMax(athlete, 'front_squat')).toEqual({ legacy: 120, strength: 120, source: 'manual' });

  await page.reload();
  await openMoreDestination(page, /Coach Preferences/);
  await targets.click();
  await expect(deadlift).toHaveValue('200');
  await expect(deadlift).toHaveAccessibleDescription(/^Entered by you\./);
  await page.setViewportSize({ width: 390, height: 844 });
  await assertNoBodyHorizontalOverflow(page);

  await deadlift.fill('');
  await save.click();
  await expect.poll(() => storedMax(athlete, LIFT)).toEqual({ legacy: null, strength: null, source: null });
  await expect.poll(() => storedMax(athlete, 'front_squat')).toEqual({ legacy: 120, strength: 120, source: 'manual' });
});

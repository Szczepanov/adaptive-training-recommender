import { describe, expect, it } from 'vitest';
import type { StrengthSession } from '../../engine/models';
import type { AthletePerformanceProfile } from '../../workouts/models';
import { deriveOneRepMaxUpdatesForSession } from '../../workouts/oneRepMaxWriteback';
import { applyEstimated1RmEdit, isEstimated1RmInput, nextClearedIds } from './estimated1RmEdit';

const NOW = '2027-01-01T10:00:00.000Z';
const LIFT = 'conventional_deadlift';

function derivedProfile(): AthletePerformanceProfile {
  return {
    ftpWatts: 250,
    estimated1RmKg: { [LIFT]: 180, front_squat: 120 },
    strength: { estimated1RmKg: { [LIFT]: 180, front_squat: 120 }, measuredAt: '2026-12-01T00:00:00.000Z' },
    estimated1RmSources: {
      [LIFT]: { source: 'derived', computedAt: '2026-12-01T00:00:00.000Z' },
      front_squat: { source: 'coach' },
    },
  };
}

describe('applyEstimated1RmEdit', () => {
  it('writes a typed value to both maps with manual provenance', () => {
    const result = applyEstimated1RmEdit(undefined, LIFT, '200', NOW);

    expect(result).toEqual({
      estimated1RmKg: { [LIFT]: 200 },
      strength: { estimated1RmKg: { [LIFT]: 200 } },
      estimated1RmSources: { [LIFT]: { source: 'manual', computedAt: NOW } },
    });
  });

  it('replaces a derived value and keeps other lifts and strength fields', () => {
    const result = applyEstimated1RmEdit(derivedProfile(), LIFT, '200', NOW);

    expect(result.estimated1RmKg).toEqual({ [LIFT]: 200, front_squat: 120 });
    expect(result.strength).toEqual({
      estimated1RmKg: { [LIFT]: 200, front_squat: 120 },
      measuredAt: '2026-12-01T00:00:00.000Z',
    });
    expect(result.estimated1RmSources).toEqual({
      [LIFT]: { source: 'manual', computedAt: NOW },
      front_squat: { source: 'coach' },
    });
    expect(result.ftpWatts).toBe(250);
  });

  it('removes a cleared lift from all three maps only', () => {
    const result = applyEstimated1RmEdit(derivedProfile(), LIFT, '  ', NOW);

    expect(result.estimated1RmKg).toEqual({ front_squat: 120 });
    expect(result.strength?.estimated1RmKg).toEqual({ front_squat: 120 });
    expect(result.estimated1RmSources).toEqual({ front_squat: { source: 'coach' } });
  });

  it('omits emptied maps so a merge write cannot overwrite the stored ones', () => {
    const typed = applyEstimated1RmEdit(undefined, LIFT, '200', NOW);

    expect(applyEstimated1RmEdit(typed, LIFT, '', NOW)).toStrictEqual({});
    expect(applyEstimated1RmEdit(undefined, LIFT, '', NOW)).toStrictEqual({});
  });

  it('leaves the profile-level date alone, which ages FTP and pace targets', () => {
    const profile = { ...derivedProfile(), measuredAt: '2026-06-01T00:00:00.000Z' };

    expect(applyEstimated1RmEdit(profile, LIFT, '200', NOW).measuredAt).toBe(profile.measuredAt);
    expect(applyEstimated1RmEdit(profile, LIFT, '', NOW).measuredAt).toBe(profile.measuredAt);
  });

  it('does not mutate the input', () => {
    const profile = derivedProfile();

    applyEstimated1RmEdit(profile, LIFT, '200', NOW);
    applyEstimated1RmEdit(profile, LIFT, '', NOW);

    expect(profile).toEqual(derivedProfile());
  });

  it.each(['0', '-5'])('returns the profile unchanged for %s, which is not a lift anyone made', value => {
    const profile = derivedProfile();

    expect(applyEstimated1RmEdit(profile, LIFT, value, NOW)).toBe(profile);
  });

  it('returns the profile unchanged for a non-finite value', () => {
    const profile = derivedProfile();

    expect(applyEstimated1RmEdit(profile, LIFT, 'abc', NOW)).toBe(profile);
    expect(applyEstimated1RmEdit(profile, LIFT, 'Infinity', NOW)).toBe(profile);
  });
});

describe('coach-entered 1RM', () => {
  it('records the coach as the source, and manual by default', () => {
    expect(applyEstimated1RmEdit(undefined, LIFT, '200', NOW, 'coach').estimated1RmSources)
      .toEqual({ [LIFT]: { source: 'coach', computedAt: NOW } });
    expect(applyEstimated1RmEdit(undefined, LIFT, '200', NOW).estimated1RmSources?.[LIFT].source).toBe('manual');
  });

  it('is not replaced by a later session estimate', () => {
    const coached = applyEstimated1RmEdit(derivedProfile(), LIFT, '200', NOW, 'coach');
    const session: StrengthSession = {
      userId: 'u1', sessionId: 's2', date: '2027-01-01', startedAt: NOW, updatedAt: NOW, state: 'completed', schemaVersion: 1,
      exercises: [{ exerciseId: LIFT, sets: [{ setIndex: 1, weightKg: 190, reps: 3, isWarmup: false, completedAt: NOW, gauge: { scale: 'rir', value: 2 } }] }],
    };

    const [outcome] = deriveOneRepMaxUpdatesForSession(session, coached.estimated1RmKg, coached.estimated1RmSources, NOW);

    expect(outcome.result).toMatchObject({ updated: false, estimatedOneRmKg: 200, source: 'coach' });
  });
});

describe('isEstimated1RmInput', () => {
  it.each(['', '  ', '1', '142.5'])('accepts %j as a clear or a positive weight', value => {
    expect(isEstimated1RmInput(value)).toBe(true);
  });

  it.each(['0', '-5', 'abc', 'Infinity'])('rejects %j', value => {
    expect(isEstimated1RmInput(value)).toBe(false);
  });
});

describe('nextClearedIds', () => {
  it('records a clear once and keeps other pending clears', () => {
    const once = nextClearedIds(new Set(['front_squat']), LIFT, ' ');

    expect([...nextClearedIds(once, LIFT, '')]).toEqual(['front_squat', LIFT]);
  });

  it('takes a clear back when a value is typed, so the save does not delete it', () => {
    expect([...nextClearedIds(new Set([LIFT, 'front_squat']), LIFT, '200')]).toEqual(['front_squat']);
  });
});

describe('typed 1RM versus session derivation (ADR-0021 D-1RMSRC)', () => {
  const session: StrengthSession = {
    userId: 'u1', sessionId: 's1', date: '2027-01-01', startedAt: NOW, updatedAt: NOW,
    state: 'completed', schemaVersion: 1,
    exercises: [{
      exerciseId: LIFT,
      sets: [{ setIndex: 1, weightKg: 170, reps: 3, isWarmup: false, completedAt: NOW, gauge: { scale: 'rpe_rts', value: 7.5 } }],
    }],
  };

  function derive(profile: AthletePerformanceProfile) {
    return deriveOneRepMaxUpdatesForSession(
      session,
      { ...profile.estimated1RmKg, ...profile.strength?.estimated1RmKg },
      profile.estimated1RmSources,
      NOW,
    )[0].result;
  }

  it('keeps a typed 200 after a logged session', () => {
    const typed = applyEstimated1RmEdit(derivedProfile(), LIFT, '200', NOW);

    expect(derive(typed)).toMatchObject({ updated: false, estimatedOneRmKg: 200, source: 'manual' });
  });

  it('resumes estimation after the value is cleared', () => {
    const typed = applyEstimated1RmEdit(derivedProfile(), LIFT, '200', NOW);
    const cleared = applyEstimated1RmEdit(typed, LIFT, '', NOW);

    expect(derive(cleared)).toMatchObject({ updated: true, estimatedOneRmKg: 187, source: 'derived' });
  });
});

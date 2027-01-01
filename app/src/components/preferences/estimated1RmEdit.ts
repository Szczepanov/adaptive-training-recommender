import type { AthletePerformanceProfile, TargetSource } from '../../workouts/models';

function withoutKey<T>(record: Record<string, T> | undefined, key: string): Record<string, T> | undefined {
  const rest = Object.entries(record ?? {}).filter(([id]) => id !== key);
  return rest.length > 0 ? Object.fromEntries(rest) : undefined;
}

/** Emptied maps are omitted, not stored as `{}`: a merge write treats an empty map as a
 *  replacement and would drop estimates derived after this form was loaded. */
function clearEstimated1Rm(profile: AthletePerformanceProfile, exerciseId: string): AthletePerformanceProfile {
  const { estimated1RmKg, estimated1RmSources, strength, ...rest } = profile;
  const { estimated1RmKg: strengthKg, ...strengthRest } = strength ?? {};
  const legacy = withoutKey(estimated1RmKg, exerciseId);
  const sources = withoutKey(estimated1RmSources, exerciseId);
  const nextStrengthKg = withoutKey(strengthKg, exerciseId);
  const nextStrength = { ...strengthRest, ...(nextStrengthKg ? { estimated1RmKg: nextStrengthKg } : {}) };

  return {
    ...rest,
    ...(legacy ? { estimated1RmKg: legacy } : {}),
    ...(sources ? { estimated1RmSources: sources } : {}),
    ...(Object.keys(nextStrength).length > 0 ? { strength: nextStrength } : {}),
  };
}

/** Blank clears the value; anything else must be a positive weight. */
export function isEstimated1RmInput(value: string): boolean {
  const kg = Number(value);
  return value.trim() === '' || (Number.isFinite(kg) && kg > 0);
}

/** An athlete's 1RM edit (ADR-0021 D-1RMSRC). A typed value is `manual`, so session
 *  derivation will not replace it (a coach's entry is `coach`, equally protected); clearing
 *  removes value and provenance. The profile-level
 *  `measuredAt` is left alone: it dates FTP and pace targets, which this edit did not measure. */
export function applyEstimated1RmEdit(
  profile: AthletePerformanceProfile | undefined,
  exerciseId: string,
  value: string,
  nowIso: string,
  source: Extract<TargetSource, 'manual' | 'coach'> = 'manual',
): AthletePerformanceProfile {
  const current = profile ?? {};
  if (!isEstimated1RmInput(value)) return current;
  if (value.trim() === '') {
    return clearEstimated1Rm(current, exerciseId);
  }

  const kg = Number(value);
  return {
    ...current,
    estimated1RmKg: { ...current.estimated1RmKg, [exerciseId]: kg },
    strength: {
      ...current.strength,
      estimated1RmKg: { ...current.strength?.estimated1RmKg, [exerciseId]: kg },
    },
    // computedAt is set so a merge write cannot leave a stale derived timestamp.
    estimated1RmSources: { ...current.estimated1RmSources, [exerciseId]: { source, computedAt: nowIso } },
  };
}

/** Clears awaiting a save: clearing a lift adds it, typing a value for it takes it back. */
export function nextClearedIds(cleared: ReadonlySet<string>, exerciseId: string, value: string): ReadonlySet<string> {
  const others = [...cleared].filter(id => id !== exerciseId);
  return new Set(value.trim() === '' ? [...others, exerciseId] : others);
}

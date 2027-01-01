import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { UserPreferences } from '../../engine/models';
import { PerformanceSections } from './PerformanceSections';

function buildPreferences(distance: 'km' | 'miles'): UserPreferences {
  return {
    userId: 'test-user',
    preferredRecoveryStyle: 'mixed',
    defaultWeekdayTimeMin: 45,
    defaultWeekendTimeMin: 60,
    preferredTimeOfDay: 'flexible',
    preferredModalities: ['Running'],
    deprioritizedModalities: [],
    avoidedModalities: [],
    unavailableModalities: [],
    explanationVerbosity: 'detailed',
    conservativeBias: false,
    preferredUnits: {
      distance,
      weight: 'kg',
      temperature: 'celsius',
    },
    performanceProfile: {
      racePredictions: {
        fiveKmSec: 1273,
        tenKmSec: 2721,
        halfMarathonSec: 6167,
        marathonSec: 12840,
      },
    },
    schemaVersion: 1,
    createdAt: '2026-08-23T00:00:00.000Z',
    updatedAt: '2026-08-23T00:00:00.000Z',
  } as UserPreferences;
}

function render(distance: 'km' | 'miles'): string {
  return renderToStaticMarkup(
    <PerformanceSections
      preferences={buildPreferences(distance)}
      updateCapability={() => undefined}
      updatePerformanceProfile={() => undefined}
      updateEstimated1Rm={() => undefined}
    />,
  );
}

describe('PerformanceSections Garmin race predictions', () => {
  it('renders Garmin finish times and metric pace benchmarks', () => {
    const html = render('km');

    expect(html).toContain('Garmin Race Predictions');
    expect(html).toContain('21:13');
    expect(html).toContain('45:21');
    expect(html).toContain('1:42:47');
    expect(html).toContain('3:34:00');
    expect(html).toContain('Pace 4:15/km');
  });

  it('derives pace per mile when imperial distance units are selected', () => {
    const html = render('miles');

    expect(html).toContain('21:13');
    expect(html).toContain('Pace 6:50/mi');
  });
});

describe('PerformanceSections strength e1RM picker (ADR-0041/PG4.1)', () => {
  it('offers every strength-1RM performance-goal-eligible exercise, not a hardcoded three-lift list', () => {
    const html = render('km');

    expect(html).toContain('Conventional Deadlift e1RM (kg)');
    expect(html).toContain('Front Squat e1RM (kg)');
    expect(html).toContain('Bench Press e1RM (kg)');
    expect(html).toContain('Romanian Deadlift e1RM (kg)');
  });
});

describe('PerformanceSections e1RM provenance (ADR-0021 D-1RMSRC)', () => {
  function renderWithSource(source?: 'manual' | 'derived' | 'coach' | 'garmin'): string {
    const preferences: UserPreferences = {
      ...buildPreferences('km'),
      performanceProfile: {
        strength: { estimated1RmKg: { conventional_deadlift: 200 } },
        ...(source ? { estimated1RmSources: { conventional_deadlift: { source } } } : {}),
      },
    };
    return renderToStaticMarkup(
      <PerformanceSections
        preferences={preferences}
        updateCapability={() => undefined}
        updatePerformanceProfile={() => undefined}
        updateEstimated1Rm={() => undefined}
      />,
    );
  }

  it.each([
    ['manual', 'Entered by you. Once saved, session estimates will not replace it. Clear it to use estimates.'],
    ['derived', 'Estimated from logged sets.'],
    ['coach', 'Set by your coach. Session estimates will not replace it.'],
    ['garmin', 'Imported from Garmin.'],
  ] as const)('describes a %s value without a keep button', (source, text) => {
    const html = renderWithSource(source);

    expect(html).toContain(text);
    expect(html).toContain('aria-describedby="e1rm-conventional_deadlift-source"');
    expect(html).toContain('id="e1rm-conventional_deadlift-source"');
    expect(html).not.toContain('Keep this value');
  });

  it('offers to keep a value with no recorded source', () => {
    const html = renderWithSource();

    expect(html).toContain('Source not recorded. The next logged session can replace it.');
    expect(html).toMatch(/<button type="button"[^>]*aria-label="Keep this value for Conventional Deadlift e1RM"/);
  });

  it('shows no provenance line for an empty input', () => {
    const html = render('km');

    expect(html).not.toContain('aria-describedby="e1rm-');
    expect(html).not.toContain('Source not recorded');
  });
});

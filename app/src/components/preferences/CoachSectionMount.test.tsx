import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { Preferences } from '.';
import { PreferencesBoundary } from './PreferencesRecovery';

const state = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock('./usePreferences', () => ({
    usePreferences: () => ({ preferences: {}, trainingIntentProfile: null, loading: false, saving: false, error: null, hasChanges: false, ...state.current }),
}));
vi.mock('../coaching/CoachAccessSection', () => ({ CoachAccessSection: ({ userId }: { userId: string }) => <p>coach access for {userId}</p> }));
vi.mock('./GarminConnectionSection', () => ({ GarminConnectionSection: () => null }));
vi.mock('./GoogleHealthConnectionSection', () => ({ GoogleHealthConnectionSection: () => null }));
vi.mock('./HealthRunYogaPresetSection', () => ({ HealthRunYogaPresetSection: () => null }));
vi.mock('./OnboardingRelaunchSection', () => ({ OnboardingRelaunchSection: () => null }));
vi.mock('./TrainingPlanSection', () => ({ TrainingPlanSection: () => null }));
vi.mock('./ModalitySections', () => ({ ModalitySections: () => null }));
vi.mock('./StyleSections', () => ({ StyleSections: () => null }));
vi.mock('./PerformanceSections', () => ({ PerformanceSections: () => null }));

describe('Preferences coach section', () => {
    it('mounts coach access under the Coach heading', () => {
        const html = renderToStaticMarkup(<Preferences userId="athlete-1" />);
        expect(html).toContain('<h2>Coach</h2>');
        expect(html).toContain('athlete-1');
    });

    it('keeps "Remove access" within reach whatever happens to the form', () => {
        for (const broken of [{ loading: true }, { preferences: null }, { isUnreadable: true }]) {
            state.current = broken;
            expect(renderToStaticMarkup(<Preferences userId="athlete-1" />)).toContain('coach access for athlete-1');
        }
        expect(renderToStaticMarkup(<Preferences userId="athlete-1" />)).toContain('Reset unreadable values');
        state.current = {};
    });

    it('shows the reset in place of a form that fails to render', () => {
        const boundary = new PreferencesBoundary({ fallback: 'reset', children: 'form' });
        expect(boundary.render()).toBe('form');
        boundary.state = PreferencesBoundary.getDerivedStateFromError();
        expect(boundary.render()).toBe('reset');
    });
});

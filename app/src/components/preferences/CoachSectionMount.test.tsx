import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { Preferences } from '.';

vi.mock('./usePreferences', () => ({
    usePreferences: () => ({ preferences: {}, trainingIntentProfile: null, loading: false, saving: false, error: null, hasChanges: false }),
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
});

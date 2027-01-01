/** Synthetic drafts for the coach plan tests. */
import { addSession, emptyPlan } from '../../coaching/planDraft';
import type { EditablePlan } from '../../coaching/planPublishing';

export function syntheticDraft(overrides: Partial<EditablePlan> = {}): EditablePlan {
    const plan = addSession(emptyPlan({ title: 'Synthetic block', startDate: '2027-01-04', weekCount: 2 }), {
        title: 'Synthetic squat', date: '2027-01-04', priority: 'key', sport: 'strength', intensity: 'moderate',
        durationMin: 40, durationMax: 50,
        definition: {
            schemaVersion: 1, id: 'def', revision: 1, title: 'Synthetic squat', intent: 'training', dominantModality: 'strength',
            duration: { min: 40, max: 50 },
            blocks: [{ id: 'b', title: 'Main', role: 'main', executionMode: 'sequential', steps: [{
                id: 's', kind: 'exercise', title: 'Squat', exerciseRef: { kind: 'unresolved_free_text', name: 'Squat' },
                dose: { kind: 'repetition', sets: 3, reps: 5 },
            }] }],
        },
    });
    return { plan, base: null, openedOn: '2027-01-01', effectiveFrom: '2027-01-01', locked: new Set(), completed: new Set(),
        laidOut: [], leftBehind: [], unplaced: [], otherPlanFrom: null, ...overrides };
}

import { createCoachWriteContext } from '../../coaching/coachWrite';
import { publishPlan, type EditablePlan } from '../../coaching/planPublishing';
import { deniedError, isAccessError } from './PlanErrors';

export type PublishView =
    | { kind: 'published' }
    | { kind: 'changed'; message: string }
    | { kind: 'started'; draft: EditablePlan; message: string }
    | { kind: 'error'; message: string }
    | { kind: 'denied'; error: unknown };

const RETRY = 'Could not publish the plan. Try again.';

const readable = (message: string): string => message.includes(' ') ? message : message.replaceAll('-', ' ');

/** One click on Publish: one change record, and every outcome turned into something to show. */
export async function publishDraft(athleteId: string, today: string, draft: EditablePlan, coachUid: string): Promise<PublishView> {
    try {
        const context = createCoachWriteContext(coachUid, 'plan', `Published plan "${draft.plan.title}"`);
        const result = await publishPlan(athleteId, today, draft, context);
        switch (result.kind) {
            case 'published': return { kind: 'published' };
            case 'changed': return { kind: 'changed', message: 'The plan changed. Reload and reapply.' };
            case 'started': return {
                kind: 'started', draft: result.draft,
                message: `The athlete already started a session today. The new plan will start on ${result.draft.effectiveFrom}; move or remove any marked session, then publish again.`,
            };
            case 'invalid': return { kind: 'error', message: `The plan cannot be published. ${result.messages.map(readable).join('; ')}` };
            case 'failed': return result.isDenied ? { kind: 'denied', error: deniedError() } : { kind: 'error', message: RETRY };
        }
    } catch (error: unknown) {
        return isAccessError(error) ? { kind: 'denied', error } : { kind: 'error', message: RETRY };
    }
}

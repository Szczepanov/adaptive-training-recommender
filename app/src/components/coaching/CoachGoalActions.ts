import { createCoachWriteContext } from '../../coaching/coachWrite';
import type { UserGoal } from '../../engine/models';
import { goalService } from '../../services/goalService';

export interface CoachGoalsContext {
    coachUid: string;
    onAccessError: (error: unknown) => void;
}

type GoalInput = Parameters<typeof goalService.createGoal>[1];

/** The goal writes for the owner, or for a coach with one fresh attribution per action. */
export function coachGoalActions(userId: string, coachUid: string | undefined) {
    const context = (summary: string) => createCoachWriteContext(coachUid!, 'goals', summary);
    return {
        create: (data: GoalInput) => coachUid
            ? goalService.createGoal(userId, data, context('Added a goal'))
            : goalService.createGoal(userId, data),
        update: (goalId: string, updates: Partial<UserGoal>) => coachUid
            ? goalService.updateGoal(userId, goalId, updates, context('Updated a goal'))
            : goalService.updateGoal(userId, goalId, updates),
        pause: (goalId: string) => coachUid
            ? goalService.updateGoal(userId, goalId, { status: 'paused' }, context('Paused a goal'))
            : goalService.pauseGoal(userId, goalId),
        reactivate: (goalId: string) => coachUid
            ? goalService.updateGoal(userId, goalId, { status: 'active' }, context('Reactivated a goal'))
            : goalService.reactivateGoal(userId, goalId),
        archive: (goalId: string) => coachUid
            ? goalService.archiveGoal(userId, goalId, context('Archived a goal'))
            : goalService.archiveGoal(userId, goalId),
    };
}

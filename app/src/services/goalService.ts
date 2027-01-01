import { doc, getDoc, setDoc, deleteDoc, collection, query, where, addDoc, deleteField, runTransaction, type DocumentData } from 'firebase/firestore';
import { getDocsRetained, releaseRetainedReads } from './firestoreReadRetention';
import { stageCoachChange, type CoachWriteContext } from '../coaching/coachWrite';
import { getDb } from '../firebase';
import type { UserGoal, GoalCategory } from '../engine/models';
import type { DataIssue, DataState } from '../engine/dataState';
import { deriveGoalCategory } from '../engine/periodization';
import { getLocalDateString } from '../utils/localDate';

type UserGoalWithId = UserGoal & { id: string };
import { validateGoal } from '../engine/validation';
import { validatePerformanceTargetForDomain } from '../engine/performanceTargetValidation';
import { getErrorCode, getErrorMessage } from '../utils/errors';

/**
 * ADR-0041: registry/subject-membership and domain/family consistency checks for a typed
 * performanceTarget are deliberately NOT part of validateGoal (see validationCore.ts's
 * comment) -- they live here, at the goal-service read/write boundary, so the
 * observations metric/performance-test registries never become reachable from
 * validationCore.ts's callers (some of which are production selection/ranking modules;
 * see observations/architecture.test.ts's OV1.4 boundary). A goal with an unresolvable
 * or domain-mismatched performanceTarget must neither be persisted nor escape a read as
 * authoritative goal data.
 */
function assertSemanticallyValidPerformanceTarget(goal: UserGoal): void {
    if (!goal.performanceTarget) return;
    const result = validatePerformanceTargetForDomain(goal.performanceTarget, goal.domain);
    if (!result.isValid) {
        throw new Error(`Performance target is invalid: ${result.message}`);
    }
}

function validateGoalForRead(raw: unknown, userId: string): { goal: UserGoal | null; error: string | null } {
    // validateGoal's own construction only guards against a MISSING createdAt (raw.createdAt
    // || new Date().toISOString()) -- a truthy but non-string value (a Firestore Timestamp
    // object, a number, ...) passes straight through untouched and would otherwise survive
    // into the returned goal, where listGoals's localeCompare-based sort would throw on it
    // for every goal in the list, not just this one. Reject it here instead, before
    // normalization, so a single corrupted document is skipped by the per-document read
    // boundary rather than taking the whole list down.
    const rawTimestamps = raw as Partial<UserGoal>;
    if (rawTimestamps.createdAt !== undefined && typeof rawTimestamps.createdAt !== 'string') {
        return { goal: null, error: 'createdAt must be a string when present' };
    }
    if (rawTimestamps.updatedAt !== undefined && typeof rawTimestamps.updatedAt !== 'string') {
        return { goal: null, error: 'updatedAt must be a string when present' };
    }

    const validation = validateGoal(raw);
    if (!validation.isValid || !validation.data) {
        return { goal: null, error: validation.errors.map(issue => `${issue.field}: ${issue.message}`).join('; ') || 'schema validation failed' };
    }
    if (validation.data.userId !== userId) {
        return { goal: null, error: 'goal ownership does not match the requested user' };
    }
    try {
        assertSemanticallyValidPerformanceTarget(validation.data);
    } catch (error: unknown) {
        return { goal: null, error: getErrorMessage(error) || 'performance target semantic validation failed' };
    }

    // validateGoal is also the write normalizer and intentionally stamps updatedAt with
    // "now". Reads must not rewrite provenance in memory, so preserve persisted timestamps
    // while keeping its normalized/precedence-safe field shape.
    const persisted = raw as Partial<UserGoal>;
    return {
        goal: {
            ...validation.data,
            ...(typeof persisted.createdAt === 'string' ? { createdAt: persisted.createdAt } : {}),
            ...(typeof persisted.updatedAt === 'string' ? { updatedAt: persisted.updatedAt } : {}),
        },
        error: null,
    };
}

function parseGoalForRead(raw: unknown, userId: string): UserGoal {
    const parsed = validateGoalForRead(raw, userId);
    if (!parsed.goal) {
        throw new Error(`Invalid goal data: ${parsed.error ?? 'unknown validation failure'}`);
    }
    return parsed.goal;
}

/**
 * Same fail-closed semantics as parseGoalForRead, but scoped to ONE document: a single
 * invalid/unresolvable goal (e.g. a performanceTarget referencing a since-removed
 * exercise) must not take an entire multi-goal list down with it. Used by listGoals/
 * getActiveGoals, which return every one of a user's goals in one call; getGoal/
 * updateGoal intentionally keep throwing since those are already scoped to one document.
 */
function tryParseGoalForRead(raw: unknown, userId: string): UserGoal | null {
    try {
        return parseGoalForRead(raw, userId);
    } catch {
        // No path or content: a coach reads these goals too, and neither belongs in their log.
        console.error('Skipping a goal that cannot be read');
        return null;
    }
}

/** category is never trusted as read directly from Firestore for a DATED goal -- it's
 *  recomputed here on every read, relative to *today*, so it can never drift as the
 *  target date approaches (see models.ts UserGoal.category and validation.ts
 *  validateGoal). Open-ended goals (no targetDate) keep whatever category was stored. */
function withResolvedCategory<T extends UserGoal>(goal: T): T {
    if (!goal.targetDate) return goal;
    return { ...goal, category: deriveGoalCategory(goal.targetDate, getLocalDateString()) };
}

/** Firestore never stores `category` for a dated goal in the first place (see
 *  createGoal/updateGoal below) -- nothing to keep in sync, nothing to go stale. */
function stripDerivedCategoryForWrite(goal: UserGoal): UserGoal {
    if (!goal.targetDate) return goal;
    const rest: Partial<UserGoal> = { ...goal };
    delete rest.category;
    return rest as UserGoal;
}

/** Builds a document payload containing only stored inputs. Event-specific inputs are
 * absent for plain/open-ended goals, and category is absent for dated goals. */
function storedGoalPayload(goal: UserGoal): DocumentData {
    const payload: DocumentData = { ...stripDerivedCategoryForWrite(goal) };
    if (!goal.targetDate || !goal.eventCategory) {
        delete payload.eventCategory;
        delete payload.eventPreset;
        delete payload.eventLifecycle;
        // timing (ADR-0012 Task 2.3) is event-only too -- same rule as eventCategory/
        // eventPreset/eventLifecycle above.
        delete payload.timing;
        delete payload.taper;
    }
    return payload;
}

/** Merge writes need explicit field deletions for values that existed on an earlier
 * version of a goal (for example when "This is a race" is unchecked, or a confirmed
 * date is reverted back to an uncertain range). */
function updatedGoalPayload(goal: UserGoal): DocumentData {
    const payload = storedGoalPayload(goal);
    if (goal.targetDate) payload.category = deleteField();
    if (!goal.targetDate || !goal.eventCategory) {
        payload.eventCategory = deleteField();
        payload.eventPreset = deleteField();
        payload.eventLifecycle = deleteField();
        payload.timing = deleteField();
        payload.taper = deleteField();
    } else if (!goal.timing) {
        payload.timing = deleteField();
        if (!goal.taper) payload.taper = deleteField();
    } else if (!goal.taper) {
        payload.taper = deleteField();
    }
    return payload;
}

/** Validates and normalizes a new or merged goal exactly as every write path must. */
function validatedGoalForWrite(raw: unknown): UserGoal {
    const validation = validateGoal(raw);
    if (!validation.isValid) {
        const errorMessages = validation.errors.map(e => `${e.field}: ${e.message}`).join('; ');
        throw new Error(`Validation failed: ${errorMessages}`);
    }
    const validatedGoal = validation.data!;
    assertSemanticallyValidPerformanceTarget(validatedGoal);
    return validatedGoal;
}

function mergedGoal(existing: UserGoalWithId, updates: Partial<UserGoal>): UserGoal {
    return validatedGoalForWrite({ ...existing, ...updates, updatedAt: new Date().toISOString() });
}

export class GoalService {
    private readonly collectionPath = 'goals';

    /**
     * List all goals for a user
     */
    /** Goals that lists leave out. They can only be deleted. */
    async listUnreadableGoalIds(userId: string): Promise<string[]> {
        const goals = await getDocsRetained(query(collection(getDb(), 'users', userId, this.collectionPath), where('userId', '==', userId)));
        return goals.docs.filter(item => !validateGoalForRead(item.data(), userId).goal).map(item => item.id);
    }

    async listGoals(userId: string): Promise<UserGoalWithId[]> {
        try {
            const collRef = collection(getDb(), 'users', userId, this.collectionPath);
            // No orderBy('category', ...) here -- category is no longer stored for dated
            // goals (see stripDerivedCategoryForWrite), so it can't be sorted server-side.
            // Grouping/sorting by category happens client-side after resolving it below.
            const q = query(
                collRef,
                where('userId', '==', userId),
            );

            const querySnapshot = await getDocsRetained(q);
            const goals = querySnapshot.docs
                .map(goalDocument => {
                    const goal = tryParseGoalForRead(
                        goalDocument.data(),
                        userId,
                    );
                    return goal ? { ...withResolvedCategory(goal), id: goalDocument.id } : null;
                })
                .filter((goal): goal is UserGoalWithId => goal !== null);

            return goals.sort((a, b) => {
                const categoryCompare = a.category.localeCompare(b.category);
                if (categoryCompare !== 0) return categoryCompare;
                if (b.priority !== a.priority) return b.priority - a.priority;
                return (b.createdAt ?? '').localeCompare(a.createdAt ?? '');
            });
        } catch (error) {
            console.error('Error listing goals:', error);
            throw error;
        }
    }

    /**
     * Get active goals only
     */
    async getActiveGoalsState(userId: string): Promise<DataState<UserGoalWithId[]>> {
        try {
            const collRef = collection(getDb(), 'users', userId, this.collectionPath);
            const querySnapshot = await getDocsRetained(query(collRef, where('status', '==', 'active')));
            const goals: UserGoalWithId[] = [];
            const issues: DataIssue[] = [];
            const revisions: string[] = [];
            for (const goalDocument of querySnapshot.docs) {
                const validation = validateGoalForRead(goalDocument.data(), userId);
                if (!validation.goal) {
                    issues.push({ code: 'schema-validation-failed', documentPath: `users/${userId}/${this.collectionPath}/${goalDocument.id}` });
                    continue;
                }
                goals.push({ ...withResolvedCategory(validation.goal), id: goalDocument.id });
                if (typeof goalDocument.data().updatedAt === 'string') revisions.push(`${goalDocument.id}:${goalDocument.data().updatedAt}`);
            }
            if (issues.length > 0) return { status: 'INVALID', issues };
            return { status: 'AVAILABLE', data: goals, revision: revisions.sort().join('|') || null };
        } catch (error: unknown) {
            return { status: 'UNAVAILABLE', operation: 'read active goals', retryable: getErrorCode(error) !== 'permission-denied' };
        }
    }

    async getActiveGoals(userId: string): Promise<UserGoalWithId[]> {
        try {
            const collRef = collection(getDb(), 'users', userId, this.collectionPath);
            const q = query(
                collRef,
                where('status', '==', 'active')
            );

            const querySnapshot = await getDocsRetained(q);
            const goals = querySnapshot.docs
                .map(goalDocument => {
                    const goal = tryParseGoalForRead(
                        goalDocument.data(),
                        userId,
                    );
                    return goal ? { ...withResolvedCategory(goal), id: goalDocument.id } : null;
                })
                .filter((goal): goal is UserGoalWithId => goal !== null);

            return goals.sort((a, b) => {
                const categoryCompare = a.category.localeCompare(b.category);
                if (categoryCompare !== 0) {
                    return categoryCompare;
                }

                return b.priority - a.priority;
            });
        } catch (error: unknown) {
            if (getErrorCode(error) === 'permission-denied' || getErrorMessage(error).includes('Missing or insufficient permissions')) {
                console.warn('Permission denied accessing goals. User may need to complete first check-in.');
                return [];
            }
            console.error('Error fetching active goals:', error);
            throw error;
        }
    }

    /**
     * Get goals by category. Category is derived for dated goals, so this can no longer
     * be a Firestore-side `where('category', '==', ...)` query -- fetch and filter
     * client-side against the resolved value instead.
     */
    async getGoalsByCategory(userId: string, category: GoalCategory): Promise<UserGoalWithId[]> {
        try {
            const goals = await this.listGoals(userId);
            return goals
                .filter(g => g.category === category)
                .sort((a, b) => {
                    if (b.priority !== a.priority) return b.priority - a.priority;
                    return (b.createdAt ?? '').localeCompare(a.createdAt ?? '');
                });
        } catch (error) {
            console.error('Error fetching goals by category:', error);
            throw error;
        }
    }

    /**
     * Get a specific goal by ID
     */
    async getGoal(userId: string, goalId: string): Promise<UserGoalWithId | null> {
        try {
            const docRef = doc(getDb(), 'users', userId, this.collectionPath, goalId);
            const docSnap = await getDoc(docRef);

            if (docSnap.exists()) {
                return {
                    ...withResolvedCategory(parseGoalForRead(
                        docSnap.data(),
                        userId,
                    )),
                    id: docSnap.id,
                };
            }
            return null;
        } catch (error) {
            console.error('Error fetching goal:', error);
            throw error;
        }
    }

    /**
     * Create a new goal
     */
    async createGoal(
        userId: string,
        goalData: Omit<UserGoal, 'userId' | 'createdAt' | 'updatedAt' | 'schemaVersion'>,
        context?: CoachWriteContext,
    ): Promise<UserGoal> {
        try {
            // Prepare data for validation
            const rawData = {
                userId,
                ...goalData
            };

            const validatedGoal = validatedGoalForWrite(rawData);
            if (context) return await this.createGoalAsCoach(userId, validatedGoal, context);

            // Create new document. `category` is intentionally left out of what's
            // persisted for a dated goal (see stripDerivedCategoryForWrite) -- the
            // returned in-memory object still carries the correct, freshly-derived value
            // for immediate UI use.
            const collRef = collection(getDb(), 'users', userId, this.collectionPath);
            const docRef = await addDoc(collRef, storedGoalPayload(validatedGoal));

            // Update with the document ID
            const goalWithId = { ...validatedGoal, id: docRef.id };
            await setDoc(docRef, storedGoalPayload(goalWithId), { merge: true });

            return goalWithId;
        } catch (error) {
            console.error('Error creating goal:', error);
            throw error;
        }
    }

    /** One transaction, so the goal and its coach change record land together (ADR-0055). */
    private async createGoalAsCoach(userId: string, goal: UserGoal, context: CoachWriteContext): Promise<UserGoal> {
        const docRef = doc(collection(getDb(), 'users', userId, this.collectionPath));
        const goalWithId = { ...goal, id: docRef.id };
        await runTransaction(getDb(), async transaction => {
            transaction.set(docRef, storedGoalPayload(goalWithId));
            stageCoachChange(transaction, userId, context);
        });
        releaseRetainedReads();
        return goalWithId;
    }

    private async updateGoalAsCoach(
        userId: string,
        goalId: string,
        updates: Partial<UserGoal>,
        context: CoachWriteContext,
    ): Promise<UserGoal> {
        const docRef = doc(getDb(), 'users', userId, this.collectionPath, goalId);
        const updated = await runTransaction(getDb(), async transaction => {
            const snapshot = await transaction.get(docRef);
            if (!snapshot.exists()) throw new Error('Goal not found');
            const existing = {
                ...withResolvedCategory(parseGoalForRead(snapshot.data(), userId)),
                id: goalId,
            };
            const next = mergedGoal(existing, updates);
            transaction.set(docRef, updatedGoalPayload(next), { merge: true });
            stageCoachChange(transaction, userId, context);
            return next;
        });
        releaseRetainedReads();
        return updated;
    }

    /**
     * Update an existing goal
     */
    async updateGoal(userId: string, goalId: string, updates: Partial<UserGoal>, context?: CoachWriteContext): Promise<UserGoal> {
        try {
            if (context) return await this.updateGoalAsCoach(userId, goalId, updates, context);

            // Get existing goal
            const existingGoal = await this.getGoal(userId, goalId);
            if (!existingGoal) {
                throw new Error('Goal not found');
            }

            const validatedGoal = mergedGoal(existingGoal, updates);

            // Merge writes must remove fields that are no longer valid rather than leave
            // a former event able to reappear after a reload or future date edit.
            const docRef = doc(getDb(), 'users', userId, this.collectionPath, goalId);
            await setDoc(docRef, updatedGoalPayload(validatedGoal), { merge: true });

            return validatedGoal;
        } catch (error) {
            console.error('Error updating goal:', error);
            throw error;
        }
    }

    /**
     * Archive a goal (sets status to 'archived')
     */
    async archiveGoal(userId: string, goalId: string, context?: CoachWriteContext): Promise<UserGoal> {
        return this.updateGoal(userId, goalId, { status: 'archived' }, context);
    }

    /**
     * Pause a goal
     */
    async pauseGoal(userId: string, goalId: string): Promise<UserGoal> {
        return this.updateGoal(userId, goalId, { status: 'paused' });
    }

    /**
     * Reactivate a goal
     */
    async reactivateGoal(userId: string, goalId: string): Promise<UserGoal> {
        return this.updateGoal(userId, goalId, { status: 'active' });
    }

    /**
     * Complete a goal
     */
    async completeGoal(userId: string, goalId: string): Promise<UserGoal> {
        return this.updateGoal(userId, goalId, { status: 'completed' });
    }

    /**
     * Delete a goal permanently
     */
    async deleteGoal(userId: string, goalId: string): Promise<void> {
        try {
            const docRef = doc(getDb(), 'users', userId, this.collectionPath, goalId);
            await deleteDoc(docRef);
        } catch (error) {
            console.error('Error deleting goal:', error);
            throw error;
        }
    }

    /**
     * Get top goal for each category
     */
    async getTopGoalsByCategory(userId: string): Promise<Record<GoalCategory, UserGoal | null>> {
        try {
            const categories: GoalCategory[] = ['short-term', 'mid-term', 'long-term'];
            const result = {} as Record<GoalCategory, UserGoal | null>;

            const allGoals = await this.listGoals(userId);
            const activeGoals = allGoals.filter(g => g.status === 'active');

            for (const category of categories) {
                const categoryGoals = activeGoals
                    .filter(g => g.category === category)
                    .sort((a, b) => {
                        if (b.priority !== a.priority) return b.priority - a.priority;
                        return (b.createdAt ?? '').localeCompare(a.createdAt ?? '');
                    });
                result[category] = categoryGoals.length > 0 ? categoryGoals[0] : null;
            }

            return result;
        } catch (error) {
            console.error('Error fetching top goals by category:', error);
            throw error;
        }
    }

    /**
     * Update goal priority
     */
    async updateGoalPriority(userId: string, goalId: string, priority: number): Promise<UserGoal> {
        if (priority < 1 || priority > 5) {
            throw new Error('Priority must be between 1 and 5');
        }
        return this.updateGoal(userId, goalId, { priority });
    }

    /**
     * Get goals statistics
     */
    async getGoalStats(userId: string): Promise<{
        total: number;
        active: number;
        paused: number;
        completed: number;
        archived: number;
        byCategory: Record<GoalCategory, number>;
    }> {
        try {
            const goals = await this.listGoals(userId);

            const stats = {
                total: goals.length,
                active: 0,
                paused: 0,
                completed: 0,
                archived: 0,
                byCategory: {
                    'short-term': 0,
                    'mid-term': 0,
                    'long-term': 0
                } as Record<GoalCategory, number>
            };

            goals.forEach(goal => {
                // Count by status
                switch (goal.status) {
                    case 'active':
                        stats.active++;
                        break;
                    case 'paused':
                        stats.paused++;
                        break;
                    case 'completed':
                        stats.completed++;
                        break;
                    case 'archived':
                        stats.archived++;
                        break;
                }

                // Count by category
                stats.byCategory[goal.category]++;
            });

            return stats;
        } catch (error) {
            console.error('Error calculating goal stats:', error);
            throw error;
        }
    }
}

// Export singleton instance
export const goalService = new GoalService();

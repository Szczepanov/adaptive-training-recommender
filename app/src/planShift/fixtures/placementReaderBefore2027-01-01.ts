/* eslint-disable -- a frozen copy, kept byte-for-byte where possible; do not modernise it */
/**
 * FROZEN COPY of how the app read placements before ADR-0055 (validateExternalPlanPlacement and
 * the history check in getPlacementHistoryState, as of 2027-01-01). It stands in for an old app
 * version in the rollback test: every overlay and history event written now must still pass it.
 * Never update it to make a test pass.
 */
const EXTERNAL_PLAN_MAX_SESSIONS = 120;
const PLACEMENT_REASON_CODES: readonly string[] = ['time', 'fatigue', 'pain', 'equipment', 'travel', 'other'];
const PLACEMENT_REASON_NOTE_MAX = 200;
const PLACEMENT_STATUSES = ['planned', 'completed', 'moved', 'dropped', 'superseded'];
const PLACEMENT_PREVIOUS_STATE_REASONS = ['current-schema-invalid', 'current-identity-mismatch', 'legacy-schema-invalid', 'legacy-identity-mismatch'];
type ValidationError = { field: string; message: string };
type ValidationResult<T> = { isValid: boolean; errors: ValidationError[]; data?: T };
type ExternalPlanPlacement = any;
type PlacementEvent = any;
type PlacementPreviousStateReason = any;

function unknownKeys(raw: Record<string, unknown>, allowed: string[]): string[] {
    return Object.keys(raw).filter(key => !allowed.includes(key));
}

function isPositiveInt(value: unknown, min: number, max: number): boolean {
    return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

function isValidDate(date: string): boolean {
    const regex = /^\d{4}-\d{2}-\d{2}$/;
    if (!regex.test(date)) return false;
    const [year, month, day] = date.split('-').map(Number);
    const parsed = new Date(Date.UTC(year, month - 1, day));
    return parsed.getUTCFullYear() === year
        && parsed.getUTCMonth() === month - 1
        && parsed.getUTCDate() === day;
}

function placementReasonError(reason: unknown, status: unknown): string | null {
    if (status !== 'moved' && status !== 'dropped') return 'A reason is only recorded on a moved or dropped session';
    if (reason === null) return null;
    if (!reason || typeof reason !== 'object' || Array.isArray(reason)) return 'reason must be an object or null';
    const value = reason as Record<string, unknown>;
    if (unknownKeys(value, ['code', 'note']).length) return 'reason has unrecognized field(s)';
    if (!(PLACEMENT_REASON_CODES as readonly unknown[]).includes(value.code)) return 'Unsupported reason code';
    if (value.note !== undefined && (typeof value.note !== 'string' || value.note.trim() === ''
        || value.note.length > PLACEMENT_REASON_NOTE_MAX)) {
        return `note must be non-empty text of at most ${PLACEMENT_REASON_NOTE_MAX} characters`;
    }
    return null;
}

export function oldValidateExternalPlanPlacement(raw: any): ValidationResult<ExternalPlanPlacement> {
    const errors: ValidationError[] = [];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return { isValid: false, errors: [{ field: 'placement', message: 'Placement must be an object' }] };
    }
    const extra = unknownKeys(raw, ['userId', 'planId', 'revision', 'assignments', 'successors', 'updatedAt']);
    if (extra.length) errors.push({ field: 'placement', message: `Unrecognized field(s): ${extra.join(', ')}` });
    if (typeof raw.userId !== 'string' || !raw.userId) errors.push({ field: 'userId', message: 'User ID is required' });
    if (typeof raw.planId !== 'string' || !/^[a-z0-9-]{1,64}$/.test(raw.planId)) errors.push({ field: 'planId', message: 'planId must be a lowercase slug' });
    if (!isPositiveInt(raw.revision, 1, 10000)) errors.push({ field: 'revision', message: 'revision must be a whole number >= 1' });
    if (typeof raw.updatedAt !== 'string') errors.push({ field: 'updatedAt', message: 'updatedAt is required' });

    if (!Array.isArray(raw.assignments)) {
        errors.push({ field: 'assignments', message: 'assignments must be a list' });
    } else if (raw.assignments.length > EXTERNAL_PLAN_MAX_SESSIONS) {
        errors.push({ field: 'assignments', message: `At most ${EXTERNAL_PLAN_MAX_SESSIONS} assignments are supported` });
    } else {
        const seen = new Set<string>();
        raw.assignments.forEach((assignment: any, index: number) => {
            const path = `assignments[${index}]`;
            if (!assignment || typeof assignment !== 'object' || Array.isArray(assignment)) {
                errors.push({ field: path, message: 'Assignment must be an object' });
                return;
            }
            const assignmentExtra = unknownKeys(assignment, ['sessionId', 'date', 'status', 'reason', 'movedFrom']);
            if (assignmentExtra.length) errors.push({ field: path, message: `Unrecognized field(s): ${assignmentExtra.join(', ')}` });
            if (typeof assignment.sessionId !== 'string' || !assignment.sessionId) {
                errors.push({ field: `${path}.sessionId`, message: 'sessionId is required' });
            } else if (seen.has(assignment.sessionId)) {
                errors.push({ field: `${path}.sessionId`, message: 'A session may hold at most one assignment' });
            } else {
                seen.add(assignment.sessionId);
            }
            if (!isValidDate(assignment.date)) errors.push({ field: `${path}.date`, message: 'date must be YYYY-MM-DD' });
            if (!PLACEMENT_STATUSES.includes(assignment.status)) errors.push({ field: `${path}.status`, message: 'Unsupported status' });
            if (assignment.movedFrom !== undefined) {
                if (assignment.status !== 'moved') errors.push({ field: `${path}.movedFrom`, message: 'movedFrom is only recorded on a moved session' });
                else if (typeof assignment.movedFrom !== 'string' || !isValidDate(assignment.movedFrom)) {
                    errors.push({ field: `${path}.movedFrom`, message: 'movedFrom must be YYYY-MM-DD' });
                }
            }
            if (assignment.reason !== undefined) {
                const reasonError = placementReasonError(assignment.reason, assignment.status);
                if (reasonError) errors.push({ field: `${path}.reason`, message: reasonError });
            }
        });
    }

    if (raw.successors !== undefined) {
        if (!raw.successors || typeof raw.successors !== 'object' || Array.isArray(raw.successors)
            || Object.entries(raw.successors).some(([id, value]) => {
                const successor = value as { revision?: unknown; sessionId?: unknown } | null;
                return !Array.isArray(raw.assignments) || !raw.assignments.some((item: any) => item && item.sessionId === id && item.status === 'superseded')
                    || !successor || !Number.isSafeInteger(successor.revision) || (successor.revision as number) <= raw.revision
                    || typeof successor.sessionId !== 'string' || !successor.sessionId;
            })) errors.push({ field: 'successors', message: 'Invalid placement successors' });
    }

    if (errors.length > 0) return { isValid: false, errors };
    return { isValid: true, errors: [], data: raw as ExternalPlanPlacement };
}

export function oldAcceptsPlacementEvent(event: PlacementEvent, userId: string, planId: string, revision: number): boolean {
    const validAssignments = (assignments: PlacementEvent['assignments']) => oldValidateExternalPlanPlacement({
        userId, planId, revision, assignments, updatedAt: '',
    }).isValid;
    return !(!event || typeof event !== 'object' || event.userId !== userId || event.planId !== planId || event.revision !== revision
                || !isValidDate(event.changedOn) || typeof event.recordedAt !== 'string'
                || !Number.isFinite(Date.parse(event.recordedAt))
                || new Date(event.recordedAt).toISOString() !== event.recordedAt
                || !validAssignments(event.previous) || !validAssignments(event.assignments)
                || (event.previousState === undefined ? event.previousStateReason !== undefined
                    : event.previousState !== 'invalid' || event.previous.length > 0
                        || !PLACEMENT_PREVIOUS_STATE_REASONS.includes(event.previousStateReason as PlacementPreviousStateReason))
                || !event.successors || typeof event.successors !== 'object' || Array.isArray(event.successors)
                || Object.values(event.successors).some((value: any) => !value || !Number.isSafeInteger(value.revision)
                    || value.revision <= revision || typeof value.sessionId !== 'string' || !value.sessionId)
                || event.assignments.some((assignment: any) => assignment.status === 'superseded' && !event.successors[assignment.sessionId]
                    && !event.previous.some((previous: any) => previous.sessionId === assignment.sessionId
                        && previous.status === 'superseded' && previous.date === assignment.date)));
}

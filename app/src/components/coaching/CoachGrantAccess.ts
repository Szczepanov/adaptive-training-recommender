import type { CoachGrant } from '../../coaching/models';
import type { DataState } from '../../engine/dataState';

export type CoachAccess = 'active' | 'ended' | 'unknown';

/** Only a readable answer can end access; a failed read leaves the screen as it is. */
export function classifyCoachGrant(state: DataState<CoachGrant>): CoachAccess {
    if (state.status === 'MISSING') return 'ended';
    if (state.status !== 'AVAILABLE') return 'unknown';
    return state.data.status === 'active' ? 'active' : 'ended';
}

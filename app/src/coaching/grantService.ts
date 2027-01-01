/** The athlete's coach grants (ADR-0055): the only source of coach authority. */
import {
    collection, doc, getDoc, getDocs, limit, orderBy, query, serverTimestamp, updateDoc,
} from 'firebase/firestore';
import { getDb } from '../firebase';
import type { DataState } from '../engine/dataState';
import type { CoachChangeWithId, CoachGrant } from './models';
import { documentState, listState, unavailable } from './readStates';
import { parseCoachChange, parseCoachGrant } from './validation';

const DEFAULT_RECENT_CHANGES = 20;

function grantRef(athleteId: string, coachUid: string) {
    return doc(getDb(), 'users', athleteId, 'coach_grants', coachUid);
}

export async function getGrantState(athleteId: string, coachUid: string): Promise<DataState<CoachGrant>> {
    try {
        const snapshot = await getDoc(grantRef(athleteId, coachUid));
        return documentState(snapshot, 'coach_grants', raw => parseCoachGrant(raw, athleteId, coachUid));
    } catch (error: unknown) {
        return unavailable('read coach access', error);
    }
}

export async function listGrants(athleteId: string): Promise<DataState<CoachGrant[]>> {
    try {
        const result = await getDocs(collection(getDb(), 'users', athleteId, 'coach_grants'));
        return listState(result.docs, 'coach_grants', (raw, coachUid) => parseCoachGrant(raw, athleteId, coachUid));
    } catch (error: unknown) {
        return unavailable('read coach access list', error);
    }
}

export async function listActiveGrants(athleteId: string): Promise<DataState<CoachGrant[]>> {
    const state = await listGrants(athleteId);
    if (state.status !== 'AVAILABLE') return state;
    return { ...state, data: state.data.filter(grant => grant.status === 'active') };
}

/** Either side may end access; the rules allow no other field to change here. */
export async function revokeGrant(athleteId: string, coachUid: string): Promise<void> {
    await updateDoc(grantRef(athleteId, coachUid), { status: 'revoked', revokedAt: serverTimestamp() });
}

export async function listRecentChanges(athleteId: string, max = DEFAULT_RECENT_CHANGES): Promise<DataState<CoachChangeWithId[]>> {
    try {
        const changes = collection(getDb(), 'users', athleteId, 'coach_changes');
        const result = await getDocs(query(changes, orderBy('createdAt', 'desc'), limit(max)));
        return listState(result.docs, 'coach_changes', (raw, id) => parseCoachChange(raw, athleteId, id));
    } catch (error: unknown) {
        return unavailable('read coach changes', error);
    }
}

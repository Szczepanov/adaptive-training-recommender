/** `users/{athlete}/coaching_settings/profile`: automatic shift and allowed training days. */
import { doc, getDoc, runTransaction, serverTimestamp } from 'firebase/firestore';
import { getDb } from '../firebase';
import type { DataState } from '../engine/dataState';
import type { ExternalWeekday } from '../engine/models';
import { releaseRetainedReads } from '../services/firestoreReadRetention';
import { stageCoachChange, type CoachWriteContext } from './coachWrite';
import { ALL_TRAINING_DAYS, type CoachingSettings } from './models';
import { documentState, unavailable } from './readStates';
import { isTrainingDayList, parseCoachingSettings } from './validation';

export interface CoachingSettingsInput {
    autoShiftEnabled: boolean;
    trainingDays: ExternalWeekday[];
}

function ref(userId: string) {
    return doc(getDb(), 'users', userId, 'coaching_settings', 'profile');
}

/** A missing document means shift is off and every day is allowed. A document that cannot be
 *  read or parsed also keeps shift off, so nothing moves on guessed settings. */
export function effectiveCoachingSettings(state: DataState<CoachingSettings>): CoachingSettingsInput {
    if (state.status !== 'AVAILABLE') return { autoShiftEnabled: false, trainingDays: [...ALL_TRAINING_DAYS] };
    return { autoShiftEnabled: state.data.autoShiftEnabled, trainingDays: [...state.data.trainingDays] };
}

export const coachingSettingsService = {
    async getState(userId: string): Promise<DataState<CoachingSettings>> {
        try {
            return documentState(
                await getDoc(ref(userId)),
                'coaching_settings',
                raw => parseCoachingSettings(raw, userId),
                data => String(data.updatedAt.toMillis()),
            );
        } catch (error: unknown) {
            return unavailable('read coaching settings', error);
        }
    },

    async save(userId: string, input: CoachingSettingsInput, context?: CoachWriteContext): Promise<void> {
        if (typeof input.autoShiftEnabled !== 'boolean' || !isTrainingDayList(input.trainingDays)) {
            throw new Error('Choose between one and seven different training days');
        }
        const target = ref(userId);
        await runTransaction(getDb(), async transaction => {
            const snapshot = await transaction.get(target);
            const createdAt: unknown = snapshot.exists() ? snapshot.data().createdAt : undefined;
            transaction.set(target, {
                userId,
                autoShiftEnabled: input.autoShiftEnabled,
                trainingDays: [...input.trainingDays],
                createdAt: createdAt ?? serverTimestamp(),
                updatedAt: serverTimestamp(),
            });
            if (context) stageCoachChange(transaction, userId, context);
        });
        if (context) releaseRetainedReads();
    },
};

import type { OutboxSnapshot } from '../training-occurrence/completedWorkoutView';
import { sessionExecutionService } from './sessionExecutionService';

/** This device's unsent or rejected diary writes for one execution; unreadable is not empty. */
export function readDiaryOutbox(userId: string, executionId: string): OutboxSnapshot {
    try {
        const receipts = sessionExecutionService.getDiaryReceipts(userId, executionId);
        const failed = receipts.filter(receipt => receipt.state === 'failed').length;
        return { status: 'read', queued: receipts.length - failed, failed };
    } catch {
        return { status: 'unreadable' };
    }
}

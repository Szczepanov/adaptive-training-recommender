/** Shared test fakes for the coaching service tests (no Firestore access). */
import { vi } from 'vitest';

export function fakeTimestamp(millis: number) {
    return { toMillis: () => millis };
}

export function createFirestoreMock() {
    const transaction = { get: vi.fn(), set: vi.fn(), update: vi.fn() };
    const batch = { set: vi.fn(), update: vi.fn(), commit: vi.fn(async () => undefined) };
    return {
        transaction,
        batch,
        module: {
            doc: vi.fn((_db: unknown, ...segments: string[]) => ({ path: segments.join('/') })),
            collection: vi.fn((_db: unknown, ...segments: string[]) => ({ path: segments.join('/') })),
            query: vi.fn((ref: { path: string }, ...constraints: unknown[]) => ({ path: ref.path, constraints })),
            where: vi.fn((...args: unknown[]) => ['where', ...args]),
            orderBy: vi.fn((...args: unknown[]) => ['orderBy', ...args]),
            limit: vi.fn((count: number) => ['limit', count]),
            getDoc: vi.fn(),
            getDocs: vi.fn(),
            setDoc: vi.fn(async () => undefined),
            updateDoc: vi.fn(async () => undefined),
            writeBatch: vi.fn(() => batch),
            runTransaction: vi.fn(async (_db: unknown, run: (tx: typeof transaction) => unknown) => run(transaction)),
            serverTimestamp: vi.fn(() => 'SERVER_TS'),
            Timestamp: { fromMillis: vi.fn((millis: number) => fakeTimestamp(millis)) },
        },
    };
}

export function snapshot(data: unknown) {
    return { exists: () => data !== undefined, data: () => data };
}

export function querySnapshot(entries: Record<string, unknown>) {
    return { docs: Object.entries(entries).map(([id, data]) => ({ id, data: () => data })) };
}

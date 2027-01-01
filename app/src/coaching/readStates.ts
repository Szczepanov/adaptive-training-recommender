/** Shared `DataState` shaping for the coaching readers. Issues carry no ids: paths name people. */
import type { DataIssue, DataState } from '../engine/dataState';
import { getErrorCode } from '../utils/errors';

export function unavailable(operation: string, error: unknown): { status: 'UNAVAILABLE'; operation: string; retryable: boolean } {
    return { status: 'UNAVAILABLE', operation, retryable: getErrorCode(error) !== 'permission-denied' };
}

function issue(collectionName: string): DataIssue {
    return { code: 'schema-validation-failed', documentPath: collectionName };
}

export function documentState<T>(
    snapshot: { exists(): boolean; data(): unknown },
    collectionName: string,
    parse: (raw: unknown) => T | null,
    revisionOf: (data: T) => string | null = () => null,
): DataState<T> {
    if (!snapshot.exists()) return { status: 'MISSING' };
    const data = parse(snapshot.data());
    return data === null
        ? { status: 'INVALID', issues: [issue(collectionName)] }
        : { status: 'AVAILABLE', data, revision: revisionOf(data) };
}

/** Skips unparseable documents and reports one issue for each. */
export function listState<T>(
    docs: ReadonlyArray<{ id: string; data(): unknown }>,
    collectionName: string,
    parse: (raw: unknown, id: string) => T | null,
): DataState<T[]> {
    const parsed = docs.map(entry => parse(entry.data(), entry.id));
    const data = parsed.filter((item): item is Awaited<T> => item !== null) as T[];
    const skipped = parsed.length - data.length;
    return {
        status: 'AVAILABLE',
        data,
        revision: null,
        ...(skipped > 0 ? { issues: Array.from({ length: skipped }, () => issue(collectionName)) } : {}),
    };
}

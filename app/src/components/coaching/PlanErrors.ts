import { getErrorCode } from '../../utils/errors';

export const OFFLINE_MESSAGE = 'You are offline. Saving is disabled.';

export const isAccessError = (error: unknown): boolean => getErrorCode(error) === 'permission-denied';

/** For a service that reports a denial as a result instead of throwing it. */
export const deniedError = (): Error => Object.assign(new Error('Access was denied'), { code: 'permission-denied' });

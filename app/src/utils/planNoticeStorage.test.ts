import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { dismissPlanNotice, isPlanNoticeDismissed, rememberNotDone, sessionsNotDone } from './planNoticeStorage';

const store = new Map<string, string>();
beforeEach(() => {
  store.clear();
  vi.stubGlobal('window', { localStorage: { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => store.set(key, value) } });
});
afterEach(() => { vi.unstubAllGlobals(); });

it('keeps dismissals and answers per account', () => {
  dismissPlanNotice('u1', 'event-1');
  rememberNotDone('u1', 'a@2027-01-04');
  expect(isPlanNoticeDismissed('u1', 'event-1')).toBe(true);
  expect([...sessionsNotDone('u1')]).toEqual(['a@2027-01-04']);
  expect(isPlanNoticeDismissed('u2', 'event-1')).toBe(false);
  expect(sessionsNotDone('u2').size).toBe(0);
});

it('stays bounded and survives damaged or missing storage', () => {
  for (let index = 0; index < 60; index += 1) dismissPlanNotice('u1', `event-${index}`);
  expect(isPlanNoticeDismissed('u1', 'event-0')).toBe(false);
  expect(isPlanNoticeDismissed('u1', 'event-59')).toBe(true);
  store.set('adaptive_training_plan_notices_u1', '{broken');
  expect(sessionsNotDone('u1').size).toBe(0);
  vi.stubGlobal('window', {});
  expect(() => dismissPlanNotice('u1', 'x')).not.toThrow();
});

/** Per-account memory of which plan notices were dismissed and which questions were answered. */
const MAX_ENTRIES = 40;

interface PlanNoticeMemory { dismissed: string[]; notDone: string[] }

const storageKey = (userId: string): string => `adaptive_training_plan_notices_${userId}`;
const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];

function read(userId: string): PlanNoticeMemory {
  try {
    const stored = JSON.parse(window.localStorage.getItem(storageKey(userId)) ?? '{}') as Partial<PlanNoticeMemory> | null;
    return { dismissed: strings(stored?.dismissed), notDone: strings(stored?.notDone) };
  } catch {
    return { dismissed: [], notDone: [] };
  }
}

function remember(userId: string, list: keyof PlanNoticeMemory, entry: string): void {
  const memory = read(userId);
  const next = { ...memory, [list]: [...memory[list].filter(item => item !== entry), entry].slice(-MAX_ENTRIES) };
  try {
    window.localStorage.setItem(storageKey(userId), JSON.stringify(next));
  } catch {
    // Without storage the notice simply shows again.
  }
}

export const isPlanNoticeDismissed = (userId: string, noticeId: string): boolean => read(userId).dismissed.includes(noticeId);
export const dismissPlanNotice = (userId: string, noticeId: string): void => remember(userId, 'dismissed', noticeId);
/** `missedAnswerKey`s the athlete said they did not do. */
export const sessionsNotDone = (userId: string): ReadonlySet<string> => new Set(read(userId).notDone);
export const rememberNotDone = (userId: string, answerKey: string): void => remember(userId, 'notDone', answerKey);

import { isValidElement, Children, type ReactElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  slots: [] as unknown[], cursor: 0, effects: [] as Array<() => unknown>,
  notice: vi.fn(), undo: vi.fn(), markDone: vi.fn(), restart: vi.fn(), changes: vi.fn(), dismissed: vi.fn(), dismiss: vi.fn(), notDone: vi.fn(), answers: new Set<string>(),
}));
vi.mock('react', async importOriginal => ({
  ...await importOriginal<typeof import('react')>(),
  useState: (initial: unknown) => {
    const index = mocks.cursor++;
    if (!(index in mocks.slots)) mocks.slots[index] = initial;
    return [mocks.slots[index], (value: unknown) => { mocks.slots[index] = value; }];
  },
  useRef: (initial: unknown) => {
    const index = mocks.cursor++;
    if (!(index in mocks.slots)) mocks.slots[index] = { current: initial };
    return mocks.slots[index];
  },
  useEffect: (effect: () => unknown) => { mocks.effects.push(effect); },
}));
vi.mock('../planShift/planShiftService', () => ({ planShiftService: {
  getShiftNotice: mocks.notice, undoShift: mocks.undo, markDone: mocks.markDone, restartPlan: mocks.restart } }));
vi.mock('../planShift/shiftState', () => ({ missedAnswerKey: (id: string, date: string) => `${id}@${date}` }));
vi.mock('../coaching/grantService', () => ({ listRecentChanges: mocks.changes }));
vi.mock('../utils/planNoticeStorage', () => ({
  isPlanNoticeDismissed: mocks.dismissed, dismissPlanNotice: mocks.dismiss, rememberNotDone: mocks.notDone, sessionsNotDone: () => mocks.answers }));
import { PlanNotice, type PlanChanges } from './PlanNotice';

type Props = { children?: ReactNode; onClick?: () => void; role?: string };
function walk(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return Array.isArray(node) ? node.flatMap(walk) : [];
  return [node, ...Children.toArray(node.props.children).flatMap(walk)];
}
const textOf = (node: ReactNode): string => Array.isArray(node) ? node.map(textOf).join('')
  : isValidElement<Props>(node) ? textOf(node.props.children) : typeof node === 'string' || typeof node === 'number' ? String(node) : '';

const onChanged = vi.fn();
const plan = { placement: {} } as never;
let changes: PlanChanges;
function render() {
  mocks.cursor = 0;
  mocks.effects = [];
  const tree = PlanNotice({ userId: 'u1', date: '2027-01-05', activePlan: plan, changes });
  return { text: textOf(tree), click: async (label: string) => {
    const button = walk(tree).find(item => item.type === 'button' && textOf(item) === label);
    if (!button) throw new Error(`No button "${label}" in: ${textOf(tree)}`);
    button.props.onClick!();
    await vi.waitFor(() => undefined);
    await new Promise(resolve => setTimeout(resolve));
  } };
}
async function load() {
  render();
  for (const effect of mocks.effects) effect();
  await new Promise(resolve => setTimeout(resolve));
  return render();
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.slots = [];
  changes = { hasCoach: false, shift: { kind: 'none' }, planJustChanged: false, onChanged };
  mocks.notice.mockResolvedValue(null);
  mocks.changes.mockResolvedValue({ status: 'AVAILABLE', data: [] });
  mocks.dismissed.mockReturnValue(false);
});

describe('PlanNotice', () => {
  it('shows nothing, and reads no coach data, for an account without a coach or a shift', async () => {
    expect((await load()).text).toBe('');
    expect(mocks.changes).not.toHaveBeenCalled();
  });

  it('explains a shift and lets the athlete say they did it', async () => {
    mocks.notice.mockResolvedValue({ id: 'e1', missed: [{ sessionId: 'a', title: 'Squat', date: '2027-01-04' }] });
    mocks.undo.mockResolvedValue({ kind: 'shifted' });
    const view = await load();
    expect(view.text).toContain('Monday was missed, so your plan moved.');
    await view.click('I did it');
    expect(mocks.undo).toHaveBeenCalledWith('u1', '2027-01-05', ['a'], mocks.answers);
    expect(onChanged).toHaveBeenCalledOnce();
  });

  it('asks which one when several were missed, and can be dismissed', async () => {
    mocks.notice.mockResolvedValue({ id: 'e1', missed: [
      { sessionId: 'a', title: 'Squat', date: '2027-01-04' }, { sessionId: 'b', title: 'Press', date: '2027-01-05' }] });
    const view = await load();
    expect(view.text).toContain('Monday and Tuesday were missed');
    expect(view.text).toContain('I did Press (Tuesday)');
    await view.click('Dismiss');
    expect(mocks.dismiss).toHaveBeenCalledWith('u1', 'e1');
    expect(render().text).toBe('');
  });

  it('asks about an unexplained activity; both answers check the plan again', async () => {
    changes = { ...changes, shift: { kind: 'confirm', sessions: [{ sessionId: 'a', title: 'Squat', date: '2027-01-04' }] } };
    const view = await load();
    expect(view.text).toContain('Did you do Squat on Monday?');
    await view.click('Yes');
    expect(mocks.markDone).toHaveBeenCalledWith('u1', '2027-01-05', 'a', '2027-01-04');
    await render().click('No');
    expect(mocks.notDone).toHaveBeenCalledWith('u1', 'a@2027-01-04');
    expect(onChanged).toHaveBeenCalledTimes(2);
  });

  it('a paused plan waits for the coach, or can be restarted without one', async () => {
    changes = { ...changes, hasCoach: true, shift: { kind: 'paused', reason: 'long_gap', missedSince: '2026-12-28' } };
    const coached = await load();
    expect(coached.text).toContain('Your plan is paused. Your coach will restart it.');
    expect(coached.text).not.toContain('Restart from');
    changes = { ...changes, hasCoach: false };
    mocks.restart.mockResolvedValue({ kind: 'paused', reason: 'no_room', missedSince: '2026-12-28' });
    await render().click('Restart');
    expect(mocks.restart).toHaveBeenCalledWith('u1', '2027-01-05', '2027-01-05', { notDone: mocks.answers });
    expect(render().text).toContain('no longer fit in the plan');
    expect(onChanged).not.toHaveBeenCalled();
  });

  it('a question raised by a restart is asked, and the answer continues the restart', async () => {
    changes = { ...changes, shift: { kind: 'paused', reason: 'long_gap', missedSince: '2026-12-28' } };
    mocks.restart.mockResolvedValueOnce({ kind: 'confirm', sessions: [{ sessionId: 'a', title: 'Squat', date: '2026-12-28' }] })
      .mockResolvedValueOnce({ kind: 'shifted' });
    await (await load()).click('Restart');
    expect(onChanged).not.toHaveBeenCalled();
    expect(render().text).toContain('Did you do Squat on Monday?');
    await render().click('No');
    expect(mocks.notDone).toHaveBeenCalledWith('u1', 'a@2026-12-28');
    expect(mocks.restart).toHaveBeenCalledTimes(2);
    expect(onChanged).toHaveBeenCalledOnce();
  });

  it('a question raised while undoing is left to the next check, never turned into a restart', async () => {
    mocks.notice.mockResolvedValue({ id: 'e1', missed: [{ sessionId: 'a', title: 'Squat', date: '2027-01-04' }] });
    mocks.undo.mockResolvedValue({ kind: 'confirm', sessions: [{ sessionId: 'b', title: 'Press', date: '2027-01-04' }] });
    await (await load()).click('I did it');
    expect(onChanged).toHaveBeenCalledOnce();
    expect(mocks.restart).not.toHaveBeenCalled();
  });

  it('mentions a recent coach change but not an old one', async () => {
    changes = { ...changes, hasCoach: true };
    const change = (ageDays: number) => ({ status: 'AVAILABLE', data: [{ id: 'c1', area: 'plan', createdAt: { toMillis: () => Date.now() - ageDays * 86_400_000 } }] });
    mocks.changes.mockResolvedValue(change(1));
    expect((await load()).text).toContain('Your coach updated your plan.');
    mocks.slots = [];
    mocks.changes.mockResolvedValue(change(8));
    expect((await load()).text).toBe('');
  });

  it('says so when saving fails', async () => {
    mocks.notice.mockResolvedValue({ id: 'e1', missed: [{ sessionId: 'a', title: 'Squat', date: '2027-01-04' }] });
    mocks.undo.mockRejectedValue(new Error('changed'));
    await (await load()).click('I did it');
    expect(render().text).toContain('could not be saved');
    expect(onChanged).not.toHaveBeenCalled();
  });
});

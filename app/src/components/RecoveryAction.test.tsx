import { describe, expect, it, vi } from 'vitest';
import { coachMount } from './coaching/CoachRender.testSupport';
import { RecoveryAction } from './RecoveryAction';

vi.mock('react', async original => (await import('./coaching/CoachRender.testSupport')).coachReactMock(await original()));
vi.mock('./useOverlayDialog', () => ({ useOverlayDialog: () => {} }));

const mount = (onConfirm: () => Promise<void>) => coachMount(
    <RecoveryAction label="Remove plan" question="Sure?" confirmLabel="Remove" onConfirm={onConfirm} />);

describe('RecoveryAction', () => {
    it('does nothing until confirmed', async () => {
        const run = vi.fn(async () => {});
        const screen = await mount(run);
        await screen.click('Remove plan');
        expect(screen.text()).toContain('Sure?');
        await screen.click('Cancel');
        expect(run).not.toHaveBeenCalled();
        await screen.click('Remove plan');
        await screen.click('Remove');
        expect(run).toHaveBeenCalledTimes(1);
        expect(screen.text()).not.toContain('Sure?');
    });

    it('says when it failed and can be tried again', async () => {
        const run = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined);
        const screen = await mount(run);
        for (const message of [true, false]) {
            await screen.click('Remove plan');
            await screen.click('Remove');
            expect(screen.text().includes('did not work')).toBe(message);
        }
    });
});

import type { ReactNode } from 'react';
import type { CoachAreaState } from './CoachArea';

interface CoachSectionProps<T> {
    title: string;
    area: CoachAreaState<T>;
    onRetry: () => void;
    children: (data: T) => ReactNode;
}

export function CoachSection<T>({ title, area, onRetry, children }: CoachSectionProps<T>) {
    return (
        <section className="coach-card" aria-label={title}>
            <h2>{title}</h2>
            {area.status === 'loading' && <p role="status">Loading...</p>}
            {area.status === 'error' && (
                <>
                    <p className="coach-error" role="alert">{area.message}</p>
                    <button type="button" className="coach-button" aria-label={`Retry ${title.toLowerCase()}`} onClick={onRetry}>Retry</button>
                </>
            )}
            {area.status === 'ready' && children(area.data)}
        </section>
    );
}

interface CoachSaveBarProps {
    label: string;
    disabled: boolean;
    online: boolean;
    status: { saving: boolean; saved: boolean; error: string | null };
}

/** Submit button and outcome of one form. */
export function CoachSaveBar({ label, disabled, online, status }: CoachSaveBarProps) {
    return (
        <div className="coach-save">
            <button type="submit" className="coach-button primary" disabled={disabled || !online || status.saving}>
                {status.saving ? 'Saving...' : label}
            </button>
            {!online && <p role="status">You are offline. Saving is disabled.</p>}
            {status.saved && <p role="status">Saved.</p>}
            {status.error && <p className="coach-error" role="alert">{status.error}</p>}
        </div>
    );
}

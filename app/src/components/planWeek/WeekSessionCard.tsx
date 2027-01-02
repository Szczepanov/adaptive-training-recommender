import { useEffect, useRef, type HTMLAttributes } from 'react';
import { occupiesDate, type PlacedSession } from '../../engine/externalPlacement';
import type { DayOrderedSession } from '../../planShift/dayOrder';
import { longDayLabel, detailsId, sessionKey } from './weekLabels';

const STATUS_LABEL: Record<PlacedSession['status'], string> = {
    planned: 'Planned', moved: 'Moved', completed: 'Done', dropped: 'Dropped', superseded: 'Superseded',
};

const MODALITY_ICON: Record<string, string> = {
    cycling: '🚴', running: '🏃', strength: '🏋️', field: '⚽', mobility: '🧘', cross_training: '🔀',
};

export interface SessionCardProps {
    item: DayOrderedSession;
    index: number;
    count: number;
    today: string;
    /** Clinical escalation: identity and status only, no controls. */
    isLocked: boolean;
    isExpanded: boolean;
    /** `sessionKey` of the card. */
    onToggleDetails: (key: string) => void;
    onReschedule: (sessionId: string, date: string) => void;
    /** Present only for a session the athlete may move. */
    move?: { onOpen: (item: DayOrderedSession) => void; handleProps: HTMLAttributes<HTMLSpanElement> };
    isDragged: boolean;
    isDropBefore: boolean;
    shouldFocus: boolean;
    onFocused?: () => void;
}

export function WeekSessionCard({ item, index, count, today, isLocked, isExpanded, onToggleDetails, onReschedule, move,
    isDragged, isDropBefore, shouldFocus, onFocused }: SessionCardProps) {
    const actions = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (!shouldFocus) return;
        // The Move button is first; a session that can no longer move leaves the next control.
        actions.current?.querySelector('button')?.focus();
        onFocused?.();
    }, [shouldFocus, onFocused]);
    const { session, date, status } = item;
    const authoredWindow = 'intraday' in session ? (session.intraday as { window: { startLocal: string; endLocal: string } } | undefined)?.window : undefined;
    const canReschedule = (status === 'planned' || status === 'moved') && date <= today;

    return (
        <li
            className={`external-week-session-item ${isDragged ? 'is-dragged' : ''} ${isDropBefore ? 'has-drop-before' : ''}`}
            data-drop-session={occupiesDate(status) ? session.id : undefined}
        >
            <div className={`external-week-session status-${status}`}>
                <span className="external-week-sr">{longDayLabel(date)}, session {index + 1} of {count}</span>
                <div className="external-week-sessionhead">
                    <span className="external-week-icon" aria-hidden="true">{MODALITY_ICON[session.gating.modality] ?? '❔'}</span>
                    {move && (
                        // Pointer only: the Move button is the keyboard and screen-reader way.
                        <span className="external-week-drag" aria-hidden="true" title="Drag to move" {...move.handleProps}>⠿</span>
                    )}
                </div>
                <div className="external-week-sessionbody">
                    <span className="external-week-title">{session.title}</span>
                    <span className="external-week-meta">
                        {session.gating.intensity} · {session.gating.durationMin}–{session.gating.durationMax} min
                        {' · '}{STATUS_LABEL[status]}
                        {item.moved && ' (not where your plan first put it)'}
                    </span>
                    {authoredWindow && <span className="external-week-meta">{authoredWindow.startLocal}–{authoredWindow.endLocal}</span>}
                </div>
                {!isLocked && (
                    <div ref={actions} className="external-week-session-actions">
                        {move && (
                            <button type="button" className="external-week-move-btn"
                                aria-label={`Move ${session.title}`} onClick={() => move.onOpen(item)}>
                                Move
                            </button>
                        )}
                        <button
                            type="button"
                            className="external-week-view-btn"
                            onClick={() => onToggleDetails(sessionKey(item))}
                            aria-expanded={isExpanded}
                            aria-controls={isExpanded ? detailsId(sessionKey(item)) : undefined}
                        >
                            {isExpanded ? 'Hide workout' : 'View workout'}
                        </button>
                        {canReschedule && (
                            <button type="button" className="external-week-missed-btn" onClick={() => onReschedule(session.id, date)}>
                                {date === today ? 'Reschedule' : 'Missed it'}
                            </button>
                        )}
                    </div>
                )}
            </div>
        </li>
    );
}

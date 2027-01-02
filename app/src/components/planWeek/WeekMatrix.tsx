import type { CSSProperties } from 'react';
import type { ExternalCritiqueFinding } from '../../engine/externalCritique';
import { sortDaySessions, type DayOrderedSession } from '../../planShift/dayOrder';
import { useSessionDrag, type DragState } from './useSessionDrag';
import type { WeekMoves } from './types';
import { longDayLabel, sessionKey, weekdayLabel } from './weekLabels';
import { WeekSessionCard, type SessionCardProps } from './WeekSessionCard';

export interface WeekMatrixProps extends Pick<SessionCardProps, 'today' | 'isLocked' | 'onToggleDetails' | 'onReschedule'> {
    days: readonly string[];
    sessions: readonly DayOrderedSession[];
    findings: readonly ExternalCritiqueFinding[];
    restDates?: readonly string[];
    expandedIds: ReadonlySet<string>;
    moves?: WeekMoves;
    onOpenMove: (item: DayOrderedSession) => void;
}

interface DayDrop {
    className: string;
    /** The card the dragged session would land before. */
    beforeId: string | null;
    message: string | null;
}

const isDraggedCard = (drag: DragState | null, { date, session }: DayOrderedSession): boolean =>
    drag !== null && drag.sessionId === session.id && drag.fromDate === date;

function dropOn(date: string, drag: DragState | null, items: readonly DayOrderedSession[]): DayDrop {
    if (!drag || drag.target?.date !== date || !drag.plan || drag.plan.kind === 'noop') return { className: '', beforeId: null, message: null };
    if (drag.plan.kind === 'refused') return { className: 'is-drop-invalid', beforeId: null, message: drag.plan.message };
    const others = items.filter(item => !isDraggedCard(drag, item) && item.status !== 'dropped' && item.status !== 'superseded');
    const before = others[drag.target.position]?.session.id ?? null;
    return { className: `is-drop-valid ${before ? '' : 'has-drop-end'}`, beforeId: before, message: null };
}

/** Days as columns (a list on narrow screens); rows are the order of sessions within a day. */
export function WeekMatrix({ days, sessions, findings, restDates, expandedIds, moves, onOpenMove, ...card }: WeekMatrixProps) {
    const { drag, handleProps } = useSessionDrag(moves);
    const byDay = days.map(date => sortDaySessions(sessions.filter(item => item.date === date)));
    const rows = Math.max(1, ...byDay.map(items => items.length));

    return (
        <ol className={`external-week-list ${drag ? 'is-dragging' : ''}`} style={{ '--week-rows': rows } as CSSProperties}>
            {days.map((date, dayIndex) => {
                const items = byDay[dayIndex];
                const drop = dropOn(date, drag, items);
                return (
                    <li key={date} data-drop-date={date} aria-label={longDayLabel(date)}
                        className={`external-week-day ${date === card.today ? 'is-today' : ''} ${drop.className}`}>
                        <div className="external-week-daylabel">
                            <span className="external-week-weekday">{weekdayLabel(date)}</span>
                            <span className="external-week-date">{date}</span>
                        </div>
                        <ol className="external-week-daybody">
                            {items.length === 0 && (restDates?.includes(date)
                                ? <li className="external-week-rest">💤 Rest day in your plan</li>
                                : <li className="external-week-empty">Nothing placed</li>)}
                            {items.map((item, index) => (
                                <WeekSessionCard
                                    {...card}
                                    key={sessionKey(item)}
                                    item={item}
                                    index={index}
                                    count={items.length}
                                    isExpanded={expandedIds.has(sessionKey(item))}
                                    move={!card.isLocked && moves?.isMovable(item)
                                        ? { onOpen: opened => { if (moves.canStart()) onOpenMove(opened); }, handleProps: handleProps(item) } : undefined}
                                    isDragged={isDraggedCard(drag, item)}
                                    isDropBefore={drop.beforeId === item.session.id}
                                    shouldFocus={moves?.focusSessionId === sessionKey(item)}
                                    onFocused={moves?.onFocused}
                                />
                            ))}
                        </ol>
                        <div className="external-week-dayfoot">
                            {drop.message && <p className="external-week-drop-message">{drop.message}</p>}
                            {findings.filter(finding => finding.date === date).map((finding, index) => (
                                <p key={`${finding.rule}-${index}`} className="external-week-finding">⚠️ {finding.detail}</p>
                            ))}
                        </div>
                    </li>
                );
            })}
        </ol>
    );
}

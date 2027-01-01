import { useState } from 'react';
import type { ExternalPlanSessionV6 } from '../../sessions/externalPlanV6';
import { dayLabel, type PlanWeekDays } from './PlanModel';

export type SessionAction = 'edit' | 'move' | 'copy' | 'remove';

interface PlanWeekProps {
    week: PlanWeekDays;
    earliest: string;
    targets: number[];
    locked: ReadonlySet<string>;
    completed: ReadonlySet<string>;
    flagged: ReadonlySet<string>;
    onAdd: (date: string) => void;
    onSession: (action: SessionAction, session: ExternalPlanSessionV6) => void;
    onCopyWeek: (toWeek: number) => void;
}

export function PlanWeek({ week, earliest, targets, locked, completed, flagged, onAdd, onSession, onCopyWeek }: PlanWeekProps) {
    const [chosen, setChosen] = useState(week.week + 1);
    const target = targets.includes(chosen) ? chosen : targets[targets.length - 1];
    const hasSessions = week.days.some(day => day.sessions.length > 0);
    const button = (action: SessionAction, text: string, session: ExternalPlanSessionV6) => (
        <button type="button" aria-label={`${text} ${session.title}`} onClick={() => onSession(action, session)}>{text}</button>
    );
    return (
        <details className="plan-week" open={week.days[6].date >= earliest}>
            <summary>Week {week.week}</summary>
            {hasSessions && target !== undefined && (
                <div className="plan-actions">
                    <label>Copy week {week.week} to week<select value={target} onChange={event => setChosen(Number(event.target.value))}>
                        {targets.map(item => <option key={item} value={item}>{item}</option>)}
                    </select></label>
                    <button type="button" onClick={() => onCopyWeek(target)}>Copy week</button>
                </div>
            )}
            <ul className="plan-list">
                {week.days.map(day => (
                    <li key={day.date} className="plan-day">
                        <div className="plan-day-head">
                            <h4>{dayLabel(day.date)}</h4>
                            {day.date >= earliest && (
                                <button type="button" aria-label={`Add session on ${dayLabel(day.date)}`} onClick={() => onAdd(day.date)}>Add session</button>
                            )}
                        </div>
                        {day.sessions.map(session => (
                            <div key={session.id} className="plan-session">
                                <span>{session.title}</span>
                                {locked.has(session.id) && <span className="plan-muted">{completed.has(session.id) ? 'Done' : 'Started'}, cannot be changed</span>}
                                {flagged.has(session.id) && <span className="plan-warning">Before the start date: move or remove it</span>}
                                <div className="plan-actions">
                                    {!locked.has(session.id) && <>{button('edit', 'Edit', session)}{button('move', 'Move', session)}</>}
                                    {button('copy', 'Copy', session)}
                                    {!locked.has(session.id) && button('remove', 'Remove', session)}
                                </div>
                            </div>
                        ))}
                    </li>
                ))}
            </ul>
        </details>
    );
}

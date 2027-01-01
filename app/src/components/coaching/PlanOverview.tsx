import type { ShiftState } from '../../planShift/shiftState';
import { dayLabel, weekDates } from './PlanModel';

type Placed = ShiftState['active']['placed'][number];

function statusLabel(item: Placed, state: ShiftState, today: string): string {
    const evidence = state.input.evidence.get(item.session.id);
    if (item.status === 'completed' || evidence === 'completed') return 'Done';
    if (evidence === 'started') return 'Started';
    if (item.status === 'dropped') return 'Dropped';
    if (item.status === 'superseded') return 'Replaced';
    if (item.date < today) return 'Missed';
    return item.status === 'moved' ? 'Moved' : 'Planned';
}

/** One plan by week, with the dates shown to the athlete. */
export function PlanOverview({ state, today, label }: { state: ShiftState; today: string; label: string }) {
    const { plan, placed } = state.active;
    const ordered = [...placed].sort((a, b) => a.date.localeCompare(b.date));
    const lastDate = ordered[ordered.length - 1]?.date ?? plan.startDate;
    const weeks: { week: number; items: Placed[] }[] = [];
    // A shifted session can land after the plan's authored last week.
    for (let week = 1; week <= plan.weekCount || weekDates(plan.startDate, week)[0] <= lastDate; week += 1) {
        const dates = weekDates(plan.startDate, week);
        weeks.push({ week, items: ordered.filter(item => item.date >= dates[0] && item.date <= dates[6]) });
    }
    return (
        <section aria-label={label}>
            <h3>{plan.title}</h3>
            <p className="plan-muted">{label}</p>
            {weeks.map(({ week, items }) => (
                <details key={week} className="plan-week" open={weekDates(plan.startDate, week)[6] >= today}>
                    <summary>Week {week}</summary>
                    {items.length === 0 ? <p className="plan-muted">No sessions.</p> : (
                        <ul className="plan-list">
                            {items.map(item => (
                                <li key={item.session.id} className="plan-row">
                                    <span>{dayLabel(item.date)}</span>
                                    <span>{item.session.title}</span>
                                    <span className="plan-muted">{statusLabel(item, state, today)}</span>
                                </li>
                            ))}
                        </ul>
                    )}
                </details>
            ))}
        </section>
    );
}

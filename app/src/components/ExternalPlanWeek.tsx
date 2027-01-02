import type { PlacementReason, PlacementReasonCode } from '../ledger/models';
import { placementReasonFrom } from './placementReason';
import { useRef, useState } from 'react';
import type { ExternalWeekCritique } from '../engine/externalCritique';
import { occupiesDate, type ReplacementProposal } from '../engine/externalPlacement';
import type { FixedActivity } from '../engine/models';
import type { DayOrderedSession } from '../planShift/dayOrder';
import { addDaysToLocalDateString } from '../utils/localDate';
import { MissedSessionPanel } from './planWeek/MissedSessionPanel';
import { MoveSessionDialog } from './planWeek/MoveSessionDialog';
import type { WeekMoves } from './planWeek/types';
import { WeekMatrix } from './planWeek/WeekMatrix';
import { sessionKey } from './planWeek/weekLabels';
import { WeekSessionDetails } from './planWeek/WeekSessionDetails';
import './ExternalPlanWeek.css';

export interface ExternalPlanWeekProps {
    userId: string;
    planTitle: string;
    weekStartDate: string;
    placed: readonly DayOrderedSession[];
    critique: ExternalWeekCritique | null;
    today: string;
    /** Active fixed activities in the week, used to exclude occupied days from the manual day picker. */
    fixedActivities?: readonly FixedActivity[];
    /** Dates the plan of the session shown on `sessionDate` cannot use: another plan or revision
     * governs them, so they are never offered as a target. */
    unavailableDatesFor?: (sessionDate: string) => readonly string[];
    /** Authored rest days (ADR-0035) in the week, shown as rest and never offered as a move target. */
    restDates?: readonly string[];
    /** Produces a proposal for a session that was not done. Never writes. May resolve
     * asynchronously when the target date's governing plan must be read. */
    onProposeReplacement: (sessionId: string, missedDate: string) => ReplacementProposal | Promise<ReplacementProposal>;
    /** Called only after the athlete confirms; `date` is null for a drop. `reason` is the optional
     * drop/move reason (`null` when none was given). */
    onConfirmReplacement: (proposal: ReplacementProposal, reason: PlacementReason | null) => void | Promise<void>;
    /** Free days in the same week, offered when the athlete rejects the proposed date. */
    onChooseDate: (sessionId: string, date: string, reason: PlacementReason | null, movedFrom: string) => void | Promise<void>;
    /** Dragging and the Move panel. */
    moves?: WeekMoves;
    /** Set when the last write failed. The week below still shows the stored placement,
     * which is accurate — nothing was written. */
    writeError?: string | null;
    /** SEP-C4: while true, this must fail closed the same way MorningDecisionCard does —
     * no workout-step detail, export/sync, or session-change (missed/reschedule) controls,
     * regardless of what was placed before the escalation became active. */
    clinicalEscalationRequired?: boolean;
}

/**
 * The placed week, with the engine's non-blocking review of it (ADR-0019 D-CRITIQUE).
 *
 * Findings are presented as observations, never as instructions and never as a reason a
 * session cannot be done — the plan's author owns selection, and the athlete owns whether
 * to act on a critique. Moving is always the athlete's own act; nothing on this screen moves
 * a session on its own.
 */
export function ExternalPlanWeek({
    userId,
    planTitle, weekStartDate, placed, critique, today, fixedActivities, unavailableDatesFor, restDates,
    onProposeReplacement, onConfirmReplacement, onChooseDate, moves, writeError = null,
    clinicalEscalationRequired = false,
}: ExternalPlanWeekProps) {
    const [proposal, setProposal] = useState<ReplacementProposal | null>(null);
    const [reasonCode, setReasonCode] = useState<PlacementReasonCode | ''>('');
    const [reasonNote, setReasonNote] = useState('');
    // A proposal may resolve asynchronously; only the latest request may fill the panel, and a
    // cancel invalidates any request still pending.
    const proposalRequest = useRef(0);
    const [choosingFor, setChoosingFor] = useState<string | null>(null);
    const [movingItem, setMovingItem] = useState<DayOrderedSession | null>(null);
    const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(() => new Set<string>());

    const days = Array.from({ length: 7 }, (_, offset) => addDaysToLocalDateString(weekStartDate, offset));
    const inWeek = placed.filter(item => item.date >= days[0] && item.date <= days[6]);
    const weekFindings = (critique?.findings ?? []).filter(finding => finding.date === null);

    const toggleDetails = (key: string) => {
        if (clinicalEscalationRequired) return;
        setExpandedIds(previous => previous.has(key)
            ? new Set([...previous].filter(other => other !== key))
            : new Set([...previous, key]));
    };

    const freeDates = (missedDate: string): string[] => {
        const occupied = new Set([
            ...inWeek.filter(item => occupiesDate(item.status)).map(item => item.date),
            ...(fixedActivities ?? []).filter(activity => !activity.isCompleted).map(activity => activity.date),
            ...(unavailableDatesFor?.(missedDate) ?? []),
            ...(restDates ?? []),
        ]);
        return days.filter(date => date >= today && !occupied.has(date));
    };

    const startProposal = async (sessionId: string, missedDate: string) => {
        if (clinicalEscalationRequired) return;
        setChoosingFor(null);
        const request = ++proposalRequest.current;
        const next = await onProposeReplacement(sessionId, missedDate);
        if (request !== proposalRequest.current) return;
        setProposal(next);
        setReasonCode('');
        setReasonNote('');
    };

    const handleConfirm = async (proposalToConfirm: ReplacementProposal) => {
        if (clinicalEscalationRequired) return;
        try {
            await onConfirmReplacement(proposalToConfirm, placementReasonFrom(reasonCode, reasonNote));
            setProposal(null);
        } catch {
            // Keep proposal open on error so athlete can retry or choose another option
        }
    };

    const handleDateChoice = async (sessionId: string, date: string, movedFrom: string) => {
        if (clinicalEscalationRequired) return;
        try {
            await onChooseDate(sessionId, date, placementReasonFrom(reasonCode, reasonNote), movedFrom);
            setProposal(null);
            setChoosingFor(null);
        } catch {
            // Keep choice open on error so athlete can retry
        }
    };

    const leaveAsIs = () => {
        proposalRequest.current += 1;
        setProposal(null);
        setChoosingFor(null);
    };

    return (
        <div className="dashboard-card external-week-card">
            <div className="card-header">
                <div className="header-title-group">
                    <h3>This week in {planTitle}</h3>
                    <span className="provisional-tag">Your plan&apos;s own schedule — reviewed, never rewritten</span>
                </div>
            </div>

            {writeError && <p className="external-week-error" role="alert">{writeError}</p>}

            {clinicalEscalationRequired && (
                <div className="clinical-escalation-hero-banner" role="alert">
                    <span className="escalation-icon" aria-hidden="true">⚠️</span>
                    <div className="escalation-content">
                        <strong className="escalation-title">Clinical Evaluation Recommended</strong>
                        <p className="escalation-text">
                            Workout details, export, and rescheduling for this imported plan are paused until
                            medical evaluation clears active training.
                        </p>
                    </div>
                </div>
            )}

            <WeekMatrix
                days={days}
                sessions={inWeek}
                findings={critique?.findings ?? []}
                restDates={restDates}
                today={today}
                isLocked={clinicalEscalationRequired}
                expandedIds={clinicalEscalationRequired ? new Set<string>() : expandedIds}
                moves={clinicalEscalationRequired ? undefined : moves}
                onToggleDetails={toggleDetails}
                onReschedule={(sessionId, date) => void startProposal(sessionId, date)}
                onOpenMove={setMovingItem}
            />

            {!clinicalEscalationRequired && inWeek.filter(item => expandedIds.has(sessionKey(item))).map(item => (
                <WeekSessionDetails key={sessionKey(item)} userId={userId} item={item} />
            ))}

            {weekFindings.length > 0 && (
                <section className="external-week-review" aria-label="Weekly review">
                    <h4>What this engine notices about the week</h4>
                    <ul>
                        {weekFindings.map((finding, index) => (
                            <li key={`${finding.rule}-${index}`}>{finding.detail}</li>
                        ))}
                    </ul>
                    <p className="external-week-review-caveat">
                        Observations only. Your plan&apos;s author decides what you train; none of this changes a
                        session or its verdict.
                    </p>
                </section>
            )}

            {proposal && !clinicalEscalationRequired && (
                <MissedSessionPanel
                    proposal={proposal}
                    today={today}
                    reasonCode={reasonCode}
                    reasonNote={reasonNote}
                    onReasonCodeChange={setReasonCode}
                    onReasonNoteChange={setReasonNote}
                    onConfirm={() => void handleConfirm(proposal)}
                    onLeave={leaveAsIs}
                    isChoosing={choosingFor === proposal.sessionId}
                    onChooseAnother={() => setChoosingFor(proposal.sessionId)}
                    freeDates={freeDates(proposal.missedDate)}
                    onChooseDate={date => void handleDateChoice(proposal.sessionId, date, proposal.missedDate)}
                />
            )}

            {movingItem && moves && !clinicalEscalationRequired && (
                <MoveSessionDialog item={movingItem} dates={days.filter(date => date >= today)} sessions={inWeek}
                    moves={moves} onClose={() => setMovingItem(null)} />
            )}
        </div>
    );
}

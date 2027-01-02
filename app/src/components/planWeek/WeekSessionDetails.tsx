import type { PlacedSession } from '../../engine/externalPlacement';
import { externalSessionDisplayPrescription } from '../../engine/externalSessionProfiles';
import type { ExternalPrescriptionStep } from '../../engine/models';
import { stepTiming } from '../externalPrescriptionUtils';
import { WorkoutExportMenu } from '../WorkoutExportMenu';
import { detailsId, sessionKey } from './weekLabels';

/** The authored workout, shown at full width below the week. */
export function WeekSessionDetails({ userId, item }: { userId: string; item: PlacedSession }) {
    const { session, date } = item;
    const prescription = externalSessionDisplayPrescription(session);
    const steps: ExternalPrescriptionStep[] = prescription.steps ?? [];
    return (
        <section id={detailsId(sessionKey(item))} className="external-week-details" aria-label={`Workout details for ${session.title}`}>
            <div className="external-week-details-header">
                <h4>{session.title} · {date}</h4>
                <WorkoutExportMenu userId={userId} date={date} title={session.title}
                    modality={session.gating.modality} externalSession={session} />
            </div>
            <div className="external-prescription">
                <h5>As your plan wrote it</h5>
                <p className="external-prescription-summary">{prescription.summary}</p>
                {steps.length > 0 && (
                    <ol className="external-prescription-steps">
                        {steps.map((step, index) => (
                            <li key={`${step.name}-${index}`}>
                                <span className="step-name">{step.name}</span>
                                {step.target && <span className="step-target">{step.target}</span>}
                                {stepTiming(step) && <span className="step-timing">{stepTiming(step)}</span>}
                                {step.notes && <span className="step-notes">{step.notes}</span>}
                            </li>
                        ))}
                    </ol>
                )}
            </div>
            {session.scaling?.reducedSummary && (
                <div className="external-scaling-summary">
                    <h5>Reduced version</h5>
                    <p>{session.scaling.reducedSummary}</p>
                </div>
            )}
            {session.scaling?.fallback && (
                <aside className="external-fallback" aria-label="Your plan author's note">
                    <h5>Your plan&apos;s note on what to do instead</h5>
                    <p>{session.scaling.fallback}</p>
                </aside>
            )}
        </section>
    );
}

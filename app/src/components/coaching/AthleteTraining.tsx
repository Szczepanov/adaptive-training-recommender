import { useCallback, useState } from 'react';
import {
    buildAthleteWeeklyExport, loadAthleteCheckins, loadAthleteMissed, loadAthleteSessions, loadAthleteWeights,
} from './AthleteTrainingData';
import { CoachAreaError, useCoachArea, useCoachSave, type CoachAccessErrorHandler } from './CoachArea';
import { formatCoachDate } from './CoachDates';
import { CoachSection } from './CoachSection';

interface AthleteTrainingProps {
    athleteId: string;
    today: string;
    onAccessError: CoachAccessErrorHandler;
}

type AreaProps = AthleteTrainingProps;

function useAthleteRead<T>(load: (athleteId: string, today: string) => Promise<T>, { athleteId, today, onAccessError }: AreaProps) {
    const read = useCallback(() => load(athleteId, today), [load, athleteId, today]);
    return useCoachArea(read, onAccessError);
}

function Sessions(props: AreaProps) {
    const area = useAthleteRead(loadAthleteSessions, props);
    return (
        <CoachSection title="Completed sessions" area={area.state} onRetry={area.retry}>
            {({ sessions, incomplete }) => (
                <>
                    {incomplete && <p className="coach-error">Some records could not be read.</p>}
                    {sessions.length === 0 && <p>No completed sessions in the last 4 weeks.</p>}
                    {sessions.map(session => (
                        <article key={session.id}>
                            <h3>{formatCoachDate(session.date, props.today)}: {session.title}</h3>
                            {session.sessionRpe !== undefined && <p>Session RPE {session.sessionRpe}</p>}
                            {session.notes && <p>{session.notes}</p>}
                            <pre className="coach-sets">{session.lines.join('\n')}</pre>
                        </article>
                    ))}
                </>
            )}
        </CoachSection>
    );
}

function Missed(props: AreaProps) {
    const area = useAthleteRead(loadAthleteMissed, props);
    return (
        <CoachSection title="Missed sessions" area={area.state} onRetry={area.retry}>
            {missed => missed.length === 0 ? <p>No missed sessions.</p> : (
                <ul className="coach-list">
                    {missed.map(item => <li key={item.id}>{formatCoachDate(item.date, props.today)}: {item.title}</li>)}
                </ul>
            )}
        </CoachSection>
    );
}

const score = (label: string, value: number | null): string | null => value === null ? null : `${label} ${value}/10`;

function Checkins(props: AreaProps) {
    const area = useAthleteRead(loadAthleteCheckins, props);
    return (
        <CoachSection title="Check-ins" area={area.state} onRetry={area.retry}>
            {rows => rows.length === 0 ? <p>No check-ins in the last 2 weeks.</p> : (
                <ul className="coach-list">
                    {rows.map(row => (
                        <li key={row.date}>
                            {formatCoachDate(row.date, props.today)}: {[
                                score('readiness', row.readiness), score('sleep', row.sleepQuality),
                                score('fatigue', row.fatigue), score('soreness', row.soreness),
                                row.painOrInjury ? 'pain or injury' : null, row.illnessSymptoms ? 'illness symptoms' : null,
                            ].filter(Boolean).join(', ') || 'no scores'}
                        </li>
                    ))}
                </ul>
            )}
        </CoachSection>
    );
}

function Weights(props: AreaProps) {
    const area = useAthleteRead(loadAthleteWeights, props);
    return (
        <CoachSection title="Body weight" area={area.state} onRetry={area.retry}>
            {({ current, logged }) => (
                <>
                    <p>{current === null ? 'No current value.' : `Current: ${current} kg`}</p>
                    <ul className="coach-list">
                        {logged.map((item, index) => <li key={`${item.date}-${index}`}>{formatCoachDate(item.date, props.today)}: {item.value} kg</li>)}
                    </ul>
                </>
            )}
        </CoachSection>
    );
}

function WeeklyExport({ athleteId, today, onAccessError }: AreaProps) {
    const build = useCoachSave(onAccessError);
    const [result, setResult] = useState<{ status: string; unreadable: string[]; text?: string } | null>(null);

    const copy = () => void build.run(async () => {
        setResult(null);
        const { text, unreadable } = await buildAthleteWeeklyExport(athleteId, today);
        // A revoked grant shows up as unreadable sources; re-check before showing anything.
        if (unreadable.length > 0) onAccessError(new CoachAreaError('Some sources could not be read', 'permission-denied'));
        try {
            await navigator.clipboard.writeText(text);
            setResult({ status: 'Copied.', unreadable });
        } catch {
            setResult({ status: 'Copy was blocked. Select the text below and copy it.', unreadable, text });
        }
    });

    return (
        <section className="coach-card" aria-label="Export">
            <button type="button" className="coach-button primary" disabled={build.saving} onClick={copy}>
                {build.saving ? 'Preparing export...' : 'Copy weekly export for AI'}
            </button>
            {build.error && <p className="coach-error" role="alert">Could not prepare the export. Try again.</p>}
            {result && <p role="status">{result.status}</p>}
            {result && result.unreadable.length > 0 && <p className="coach-error">Could not read: {result.unreadable.join(', ')}. The export is incomplete.</p>}
            {result?.text && <textarea readOnly aria-label="Weekly export" rows={12} value={result.text} />}
        </section>
    );
}

export function AthleteTraining(props: AthleteTrainingProps) {
    return (
        <>
            <WeeklyExport {...props} />
            <Sessions {...props} />
            <Missed {...props} />
            <Checkins {...props} />
            <Weights {...props} />
        </>
    );
}

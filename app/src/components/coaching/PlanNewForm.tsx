import { useState, type FormEvent } from 'react';
import { MAX_PLAN_WEEKS } from '../../planShift/rebasePlan';
import { newPlanError, nextMonday, type NewPlanValues } from './PlanModel';

interface PlanNewFormProps {
    today: string;
    isBusy: boolean;
    onCreate: (values: NewPlanValues) => void;
    onCancel: () => void;
}

export function PlanNewForm({ today, isBusy, onCreate, onCancel }: PlanNewFormProps) {
    const [values, setValues] = useState<NewPlanValues>(() => ({ title: '', startDate: nextMonday(today), weekCount: 4 }));
    const [error, setError] = useState<string | null>(null);
    const submit = (event: FormEvent) => {
        event.preventDefault();
        const problem = newPlanError(values, today);
        setError(problem);
        if (!problem) onCreate(values);
    };
    return (
        <form className="plan-panel" aria-label="New plan" onSubmit={submit} noValidate>
            <h3>New plan</h3>
            <div className="plan-grid">
                <label>Plan title<input value={values.title} onChange={event => setValues({ ...values, title: event.target.value })} /></label>
                <label>Start date (a Monday)<input type="date" value={values.startDate} onChange={event => setValues({ ...values, startDate: event.target.value })} /></label>
                <label>Number of weeks<input type="number" min={1} max={MAX_PLAN_WEEKS} value={values.weekCount || ''} onChange={event => setValues({ ...values, weekCount: Number(event.target.value) })} /></label>
            </div>
            {error && <p role="alert">{error}</p>}
            <div className="plan-actions">
                <button type="button" onClick={onCancel}>Cancel</button>
                <button type="submit" className="plan-primary" disabled={isBusy}>Add sessions</button>
            </div>
        </form>
    );
}

/** Maximum warnings listed before collapsing the rest into a count. */
const WARNING_DISPLAY_CAP = 10;

export function ImportValidationErrors({ issues }: { issues: { field: string; message: string }[] }) {
    return (
        <section className="external-import-errors" aria-label="Validation errors">
            <h4>This plan was not stored</h4>
            <p>Every problem is listed, not just the first, so one round of fixes is enough.</p>
            <ul>
                {issues.map((issue, index) => (
                    <li key={`${issue.field}-${index}`}><code>{issue.field}</code> — {issue.message}</li>
                ))}
            </ul>
        </section>
    );
}

export function ImportFieldWarnings({ warnings }: { warnings: string[] }) {
    if (warnings.length === 0) return null;
    const hidden = warnings.length - WARNING_DISPLAY_CAP;
    return (
        <section className="external-import-diff" aria-label="Ignored field warnings">
            <h5>Ignored fields</h5>
            <p>You can still import. Fix the JSON first if these values matter.</p>
            <ul>
                {warnings.slice(0, WARNING_DISPLAY_CAP).map((warning, index) => (
                    <li key={`${warning}-${index}`}>{warning}</li>
                ))}
            </ul>
            {hidden > 0 && <p>And {hidden} more.</p>}
        </section>
    );
}

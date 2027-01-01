/** Consent text, version 1 (design section 3). Change it only with `COACH_CONSENT_VERSION`. */
export function CoachConsentScope() {
    return (
        <>
            <p>
                They can <strong>see</strong> your plan, logged training, goals, maxes, body measurements, nutrition, check-ins (including
                illness, pain and injury answers) and synced recovery data.
            </p>
            <p>They can <strong>change</strong> your plan, goals, maxes, training setup and schedule, without asking each time.</p>
            <p>They <strong>cannot</strong> change what you logged, your password or your device connections.</p>
            <p>You can remove access at any time. They may keep what they have already seen or copied.</p>
        </>
    );
}

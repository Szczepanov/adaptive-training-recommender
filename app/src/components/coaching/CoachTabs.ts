export const COACH_TABS = [
    { id: 'setup', label: 'Setup' },
    { id: 'plan', label: 'Plan' },
    { id: 'training', label: 'Training' },
] as const;

export type CoachTab = typeof COACH_TABS[number]['id'];

/** Arrow, Home and End navigation of the tab list; null for other keys. */
export function nextCoachTab(current: CoachTab, key: string): CoachTab | null {
    const index = COACH_TABS.findIndex(tab => tab.id === current);
    const count = COACH_TABS.length;
    const target = { ArrowRight: (index + 1) % count, ArrowLeft: (index + count - 1) % count, Home: 0, End: count - 1 }[key];
    return target === undefined ? null : COACH_TABS[target].id;
}

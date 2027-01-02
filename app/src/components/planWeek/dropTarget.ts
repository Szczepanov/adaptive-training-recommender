export interface DropTarget {
    date: string;
    /** Index among the other sessions of that day. */
    position: number;
}

/** The day under the pointer and where in it the dragged session would go. */
export function dropTargetAt(x: number, y: number, dragged: { sessionId: string; date: string },
    root: Pick<Document, 'elementFromPoint'> = document): DropTarget | null {
    const day = root.elementFromPoint(x, y)?.closest<HTMLElement>('[data-drop-date]');
    const date = day?.dataset.dropDate;
    if (!day || !date) return null;
    const position = [...day.querySelectorAll<HTMLElement>('[data-drop-session]')]
        // Another day may belong to another plan that uses the same id.
        .filter(card => date !== dragged.date || card.dataset.dropSession !== dragged.sessionId)
        .filter(card => {
            const box = card.getBoundingClientRect();
            return y > box.top + box.height / 2;
        }).length;
    return { date, position };
}

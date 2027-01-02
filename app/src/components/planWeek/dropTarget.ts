export interface DropTarget {
    date: string;
    /** Index among the other sessions of that day. */
    position: number;
}

/** The day under the pointer and where in it the dragged session would go. */
export function dropTargetAt(x: number, y: number, draggedSessionId: string,
    root: Pick<Document, 'elementFromPoint'> = document): DropTarget | null {
    const day = root.elementFromPoint(x, y)?.closest<HTMLElement>('[data-drop-date]');
    const date = day?.dataset.dropDate;
    if (!day || !date) return null;
    const position = [...day.querySelectorAll<HTMLElement>('[data-drop-session]')]
        .filter(card => card.dataset.dropSession !== draggedSessionId)
        .filter(card => {
            const box = card.getBoundingClientRect();
            return y > box.top + box.height / 2;
        }).length;
    return { date, position };
}

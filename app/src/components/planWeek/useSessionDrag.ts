import { useEffect, useRef, useState, type PointerEvent } from 'react';
import type { MovePlan } from '../../planShift/athleteMove';
import type { DayOrderedSession } from '../../planShift/dayOrder';
import { dropTargetAt, type DropTarget } from './dropTarget';
import type { WeekMoves } from './types';

export interface DragState {
    sessionId: string;
    fromDate: string;
    target: DropTarget | null;
    plan: MovePlan | null;
}

const SCROLL_EDGE_PX = 64;
const SCROLL_STEP_PX = 16;

/** The handle owns `touch-action: none`, so the page does not scroll by itself during a drag. */
function scrollNearEdge(y: number): void {
    if (y < SCROLL_EDGE_PX) window.scrollBy(0, -SCROLL_STEP_PX);
    else if (y > window.innerHeight - SCROLL_EDGE_PX) window.scrollBy(0, SCROLL_STEP_PX);
}

/** Dragging by pointer events, so mouse and touch behave the same. Escape and pointercancel abort. */
export function useSessionDrag(moves: WeekMoves | undefined) {
    const [drag, setDrag] = useState<DragState | null>(null);
    // Pointer events can arrive before a render, so the handlers read this copy.
    const current = useRef<DragState | null>(null);
    const update = (next: DragState | null) => {
        current.current = next;
        setDrag(next);
    };
    const lastPoint = useRef<{ x: number; y: number } | null>(null);
    /** Recomputes the target and its preview under the last pointer position. */
    const retarget = () => {
        const state = current.current;
        const point = lastPoint.current;
        if (!moves || !state || !point) return;
        const target = dropTargetAt(point.x, point.y, { sessionId: state.sessionId, date: state.fromDate });
        const plan = target ? moves.preview({ sessionId: state.sessionId, fromDate: state.fromDate, toDate: target.date, position: target.position }) : null;
        update({ ...state, target, plan });
    };

    const latestRetarget = useRef(retarget);
    useEffect(() => { latestRetarget.current = retarget; });

    const isDragging = drag !== null;
    useEffect(() => {
        if (!isDragging) return;
        const cancelOnEscape = (event: KeyboardEvent) => {
            if (event.key !== 'Escape') return;
            current.current = null;
            setDrag(null);
        };
        // The week can move under a still pointer; capture also hears nested scrollers.
        document.addEventListener('keydown', cancelOnEscape);
        const onScroll = () => latestRetarget.current();
        window.addEventListener('scroll', onScroll, true);
        return () => {
            document.removeEventListener('keydown', cancelOnEscape);
            window.removeEventListener('scroll', onScroll, true);
        };
    }, [isDragging]);

    const handleProps = (item: DayOrderedSession) => ({
        onPointerDown: (event: PointerEvent<HTMLElement>) => {
            if (!moves || event.button !== 0) return;
            event.preventDefault();
            event.currentTarget.setPointerCapture(event.pointerId);
            lastPoint.current = null;
            update({ sessionId: item.session.id, fromDate: item.date, target: null, plan: null });
        },
        onPointerMove: (event: PointerEvent<HTMLElement>) => {
            if (!moves || !current.current) return;
            lastPoint.current = { x: event.clientX, y: event.clientY };
            scrollNearEdge(event.clientY);
            retarget();
        },
        onPointerUp: () => {
            const state = current.current;
            update(null);
            if (!moves || !state?.target || !state.plan) return;
            if (state.plan.kind === 'refused') moves.announce(state.plan.message);
            if (state.plan.kind !== 'save') return;
            void moves.commit({ sessionId: state.sessionId, fromDate: state.fromDate, toDate: state.target.date, position: state.target.position });
        },
        onPointerCancel: () => update(null),
        onLostPointerCapture: () => update(null),
    });

    return { drag, handleProps };
}

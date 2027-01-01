import { useEffect, useRef, type RefObject } from 'react';

const FOCUSABLE = 'button:not([disabled]), a[href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), details > summary:first-of-type, [tabindex]:not([tabindex="-1"])';
let activeScrollLocks = 0;
let previousBodyOverflow = '';
let previousRootOverflow = '';
/** `returnTo` lists where focus goes when the dialog closes: the first element still on the page. */
interface ActiveDialog { returnTo: HTMLElement[] }
const activeDialogs: ActiveDialog[] = [];

/** Shared page scroll lock; a second open overlay cannot unlock the first one. */
export function useOverlayScrollLock(open: boolean): void {
    useEffect(() => {
        if (!open) return;
        if (activeScrollLocks++ === 0) {
            previousBodyOverflow = document.body.style.overflow;
            previousRootOverflow = document.documentElement.style.overflow;
            document.body.style.overflow = 'hidden';
            document.documentElement.style.overflow = 'hidden';
        }
        return () => {
            if (--activeScrollLocks === 0) {
                document.body.style.overflow = previousBodyOverflow;
                document.documentElement.style.overflow = previousRootOverflow;
            }
        };
    }, [open]);
}

/** Keep a focused control in view when a mobile keyboard or browser chrome resizes the viewport. */
export function useOverlayFocusVisibility(open: boolean, panelRef: RefObject<HTMLElement | null>): void {
    useEffect(() => {
        if (!open) return;
        let revealFrame = 0;
        const revealFocusedControl = () => {
            window.cancelAnimationFrame(revealFrame);
            revealFrame = window.requestAnimationFrame(() => {
                const panel = panelRef.current;
                const active = document.activeElement;
                if (!(active instanceof HTMLElement) || !panel?.contains(active)) return;
                const viewport = window.visualViewport;
                const top = viewport?.offsetTop ?? 0;
                const bottom = top + (viewport?.height ?? window.innerHeight);
                const rect = active.getBoundingClientRect();
                if (rect.top < top + 8 || rect.bottom > bottom - 8) {
                    active.scrollIntoView({ block: 'nearest', inline: 'nearest' });
                }
            });
        };
        const handleFocusIn = (event: FocusEvent) => {
            if (event.target instanceof Node && panelRef.current?.contains(event.target)) {
                revealFocusedControl();
            }
        };
        document.addEventListener('focusin', handleFocusIn);
        window.addEventListener('resize', revealFocusedControl);
        window.visualViewport?.addEventListener('resize', revealFocusedControl);
        return () => {
            window.cancelAnimationFrame(revealFrame);
            document.removeEventListener('focusin', handleFocusIn);
            window.removeEventListener('resize', revealFocusedControl);
            window.visualViewport?.removeEventListener('resize', revealFocusedControl);
        };
    }, [open, panelRef]);
}

/** Focus behavior for overlays that do not already own a focus lifecycle. */
export function useOverlayDialog(
    open: boolean,
    panelRef: RefObject<HTMLElement | null>,
    onDismiss?: () => void,
    initialFocusSelector?: string,
    shouldRestoreFocus?: () => boolean,
): void {
    useOverlayScrollLock(open);
    useOverlayFocusVisibility(open, panelRef);
    const dismissRef = useRef(onDismiss);
    const shouldRestoreFocusRef = useRef(shouldRestoreFocus);
    useEffect(() => {
        dismissRef.current = onDismiss;
        shouldRestoreFocusRef.current = shouldRestoreFocus;
    }, [onDismiss, shouldRestoreFocus]);

    useEffect(() => {
        if (!open) return;
        const dialog: ActiveDialog = { returnTo: document.activeElement instanceof HTMLElement ? [document.activeElement] : [] };
        activeDialogs.push(dialog);
        const focusInitialControl = () => {
            const panel = panelRef.current;
            if (!panel) return;
            (initialFocusSelector ? panel.querySelector<HTMLElement>(initialFocusSelector) : null)?.focus();
            if (!panel.contains(document.activeElement)) {
                (panel.querySelector<HTMLElement>(FOCUSABLE) ?? panel).focus();
            }
        };
        const frame = window.requestAnimationFrame(() => {
            if (activeDialogs[activeDialogs.length - 1] !== dialog) return;
            focusInitialControl();
        });
        const handleFocusIn = (event: FocusEvent) => {
            if (activeDialogs[activeDialogs.length - 1] !== dialog) return;
            const panel = panelRef.current;
            if (!panel || !(event.target instanceof Node) || panel.contains(event.target)) return;
            focusInitialControl();
        };
        const handleKeyDown = (event: KeyboardEvent) => {
            if (activeDialogs[activeDialogs.length - 1] !== dialog || event.defaultPrevented) return;
            const panel = panelRef.current;
            if (!panel) return;
            if (event.key === 'Escape' && dismissRef.current) {
                event.preventDefault();
                dismissRef.current();
                return;
            }
            if (event.key !== 'Tab') return;
            const items = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE))
                .filter(item => item.getClientRects().length > 0);
            if (!items.length) {
                event.preventDefault();
                panel.focus();
                return;
            }
            const first = items[0];
            const last = items[items.length - 1];
            const active = document.activeElement;
            const beforeFirst = active && (active.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
            const afterLast = active && (active.compareDocumentPosition(last) & Node.DOCUMENT_POSITION_PRECEDING) !== 0;
            if (event.shiftKey && (active === first || !panel.contains(active) || beforeFirst)) {
                event.preventDefault();
                last.focus();
            } else if (!event.shiftKey && (active === last || !panel.contains(active) || afterLast)) {
                event.preventDefault();
                first.focus();
            }
        };
        document.addEventListener('focusin', handleFocusIn);
        document.addEventListener('keydown', handleKeyDown);
        return () => {
            window.cancelAnimationFrame(frame);
            document.removeEventListener('focusin', handleFocusIn);
            document.removeEventListener('keydown', handleKeyDown);
            const index = activeDialogs.indexOf(dialog);
            const wasTopmost = index !== -1 && index === activeDialogs.length - 1;
            if (index !== -1) activeDialogs.splice(index, 1);
            if (shouldRestoreFocusRef.current?.() === false) return;
            if (wasTopmost) dialog.returnTo.find(element => element.isConnected)?.focus();
            // Closing together with the dialog above it: that one restores focus for both.
            else activeDialogs[index]?.returnTo.push(...dialog.returnTo);
        };
    }, [open, panelRef, initialFocusSelector]);
}

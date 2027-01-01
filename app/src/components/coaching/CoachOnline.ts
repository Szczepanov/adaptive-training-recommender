import { useEffect, useState } from 'react';

const currentlyOnline = (): boolean => typeof navigator === 'undefined' || navigator.onLine !== false;

/** Saving is disabled while this is false. */
export function useCoachOnline(): boolean {
    const [online, setOnline] = useState(currentlyOnline);
    useEffect(() => {
        if (typeof window === 'undefined' || !window.addEventListener) return;
        const update = () => setOnline(currentlyOnline());
        window.addEventListener('online', update);
        window.addEventListener('offline', update);
        update();
        return () => {
            window.removeEventListener('online', update);
            window.removeEventListener('offline', update);
        };
    }, []);
    return online;
}

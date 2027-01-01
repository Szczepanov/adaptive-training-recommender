import { lazy, Suspense, useState } from 'react';
import App from './App';
import { readInviteCode, withoutInvite } from './coaching/inviteService';
import { useAuth } from './contexts/AuthContext';

const InviteConsent = lazy(() => import('./components/coaching/InviteConsent').then(m => ({ default: m.InviteConsent })));

export function AccountScopedApp() {
  const { userId, authPhase } = useAuth();
  // Read once: the link must survive signing in or signing up, which happen on the same page.
  const [inviteCode, setInviteCode] = useState(() => readInviteCode(window.location.search));

  // React preserves state for a component rendered at the same tree position. Make the
  // authenticated identity part of App's position so an account transition destroys the
  // previous account's entire UI/state subtree, including stale async callback targets.
  // Keep all unauthenticated auth phases on one key so auth bootstrap cannot reset login UI.
  const accountStateKey = userId ? `user:${userId}` : 'anonymous';

  // ADR-0055: the invite is answered before the app mounts, so the app opens with the result.
  if (userId && authPhase === 'AUTHENTICATED' && inviteCode) {
    return (
      <div className="app-container">
        <main className="app-content" tabIndex={-1}>
          <Suspense fallback={<div className="loading-state" role="status">Loading invite...</div>}>
            <InviteConsent
              key={accountStateKey}
              userId={userId}
              code={inviteCode}
              onDone={() => {
                window.history.replaceState(window.history.state, '', withoutInvite(window.location));
                setInviteCode(null);
              }}
            />
          </Suspense>
        </main>
      </div>
    );
  }
  return <App key={accountStateKey} />;
}

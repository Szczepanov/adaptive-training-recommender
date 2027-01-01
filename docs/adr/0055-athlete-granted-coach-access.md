# ADR-0055: Athlete-Granted Coach Access and Automatic Plan Shift

* **Status:** Accepted, effective when the owner merges the PR that adds this file
* **Date:** 2027-01-01
* **Deciders:** Repository owner
* **Amends (in part):** [ADR-0002](./0002-user-scoped-firestore-isolation.md): one named exception to owner-only
  access. [ADR-0019](./0019-externally-authored-plans-and-session-adjudication.md): a missed session may move without a per-move
  confirmation, only on a plan where automatic shift is switched on.
* **Related:** [ADR-0052](./0052-user-ledger-and-external-ai-planning-authority.md),
  [ADR-0053](./0053-firestore-rules-scope.md)
* **Design:** [coach access and automatic shift](../superpowers/specs/2027-01-01-coach-access-design.md)
* **Build guide:** [implementation plan](../plans/2027-01-01-coach-access-implementation.md)

## Context

The owner coaches other people who do not want to plan, import or confirm anything. They want to open the app and see
today's session and the next days. Today only the account owner can read or write an account, and a missed session
moves only after the athlete confirms a proposal for that one session.

## Decision

1. **Access is granted by the athlete, never by knowing a UID.** A coach creates a single-use invite. The signed-in
   athlete accepts it, which creates `users/{athleteUid}/coach_grants/{coachUid}`. That document is the only source of
   authority. Without an `active` grant, every coach read and write is denied.
2. **The grant is standing consent.** The coach's changes take effect without a tap by the athlete. The grant has no
   expiry date, and either side can end it at any time. Revocation stops all further server access at once.
3. **The coach writes only what the coach owns:** goals, training setup, selected preferences including maxes, plan
   revisions, plan placement, and shift settings. Logged training, check-ins, measurements, sign-in and device
   connections are never writable by a coach. A coach cannot delete anything.
4. **Every coach write is attributable, and the rules enforce it.** Each commit must also create an immutable
   `coach_changes` record. A write without a new record is denied. The rules prove who wrote, when and in which area; the
   summary text is supplied by the coach's app.
5. **Automatic shift is a calendar rule, not a planning engine.** It moves authored sessions to later dates in the
   authored order. It never changes, ranks, replaces or creates a session, and never moves a fixed session or an
   event. It is off by default, and it stops and asks for the coach when its limits are reached.

## Consequences

* ADR-0002 still holds for everyone without a grant, and for every collection not listed in the design.
* The ruleset gains a second principal, so the emulator suite must cover owner, active coach, revoked coach, unrelated
  user and signed-out for every affected path.
* Data a coach has already seen can remain in that device's local cache after revocation. Revocation cannot recall it.
* The engine stays frozen. Shift logic lives outside `app/src/engine/` and holds no training-dose knowledge.

## Alternatives considered

* **Send and apply** (the coach prepares in their own account, the athlete's app applies it): fewer rule changes, but
  two copies that can disagree, and no view of training.
* **Server-mediated writes:** one control point, but the TypeScript plan validators would need a second
  implementation, plus a service to operate.
* **Sharing the athlete's password:** no attribution, no scope, no safe revocation. Rejected.

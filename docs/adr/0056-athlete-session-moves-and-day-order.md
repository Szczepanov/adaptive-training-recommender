# ADR-0056: Athlete Moves of Upcoming Sessions, Day Order, and Moves Ahead of a Plan's Start

* **Status:** Accepted, effective when the owner merges the PR that adds this file
* **Date:** 2027-01-02
* **Deciders:** Repository owner
* **Related:** [ADR-0019](./0019-externally-authored-plans-and-session-adjudication.md) (placement
  overlay), [ADR-0036](./0036-intraday-training-windows-and-reassessment.md) (intraday bundles),
  [ADR-0055](./0055-athlete-granted-coach-access.md) (coach access and automatic shift)

## Context

An athlete could move only a session that was due or missed. A plan that starts next week could not
be started early: before its start date no plan governs today, so the session could not be moved
there. Several sessions on one day had no order the athlete could change.

## Decision

1. **The athlete may move any open, movable, not started session** dated today or later to a day in
   the shown week, by drag or by the Move panel. Both use `planAthleteMove` and save to the overlay
   of the plan that governs the session (`usePlanMoves`). Rest days, days with an open fixed
   activity and days governed by another plan or revision are refused. A day may not receive a
   fourth open session through a move. A dependent intraday session may not come before its
   prerequisite. A save that takes a started session off today or an earlier date, or changes its
   place within today, is refused by `movedSessionGuard` in the save transaction. When the last
   sessions left on a day are in their usual order again, their `dayOrder` is dropped.
2. **The order of a day is an optional overlay field, `dayOrder`.** Display order is `dayOrder`, else
   authored `intraday.order`, else the plan's session order (`compareDaySessions`), on every screen
   that lists a day. It is a display choice only: recovery, adjudication, launch gating and the
   engine do not read it. Open clients that predate it reject unknown assignment keys, so it is
   written only when a day holds two or more sessions and the wanted order differs from the default.
3. **A change of order alone is not a date move.** A session without an assignment is recorded as
   `planned` on the date it was shown, with no `movedFrom`.
4. **Moves ahead of a start govern as a fallback** (`preStartPlan.ts`). Only when no plan otherwise
   governs date D, a plan governs D if D is within the six days before the first day of its newest
   revision and that revision's overlay puts a session exactly on D. The first day is the later of
   the start date and the effective date. Overlays outside that window are not read. When several plans hold D, the
   latest import wins, and a failed read of one that would have won is reported, not skipped.
5. **A republished plan keeps such dates.** `rebasePlan` moves the start back by whole weeks and
   renumbers every week-relative field, so absolute dates do not change. Publishing stores an
   assignment for each moved-ahead session, and keeps chosen day order where it still differs from
   the default. A moved-ahead session shown today or earlier that was started is not replaced,
   whenever the new version takes effect: the coach's draft keeps it as it was, on its
   calendar date, for a retry. A pasted new version of the same plan that would replace one
   started today is refused, whichever plan governs today. Another plan that starts later takes
   no such day and is not refused. While a move is being saved no other move can be started.

## Consequences

* A session moved ahead and then not done still counts as missed, and the automatic shift moves it,
  also after a republish. A date another revision or plan governs is theirs instead.
* A start from a revision that has been replaced is refused on a moved-ahead date.
* The coaching history does not treat a date a session left before it arrived as a possible attempt.
* Publishing a new version by pasting JSON does not carry day order or moves over, as before. Its start check looks at
  today only: a moved-ahead session started on an earlier day keeps its execution record but is no
  longer shown by the pasted plan.
* The engine stays frozen. No policy version change.

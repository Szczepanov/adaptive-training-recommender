# Coach access and automatic shift: design

**Status:** Approved when the owner merges the PR that adds this file.
**Decision record:** [ADR-0055](../../adr/0055-athlete-granted-coach-access.md).
**Build guide:** [implementation plan](../../plans/2027-01-01-coach-access-implementation.md).

## 1. What we are building and why

The owner coaches a few people. One wants a precise strength plan. Another is a beginner training for health. Neither
wants to handle plans. The coach signs in with their own account and sets everything up, with the athlete present or
not. The athlete opens the app and trains. If a session is missed, it and the sessions after it move.

**Success:** after accepting one invite, an athlete never needs to import, confirm or configure anything.

**Goals**
- A coach can enter goals, maxes, training days, equipment, injuries and a plan for an athlete, and change them later.
- An athlete lands on Home with today's session and the next 7 days.
- Missed sessions shift forward automatically, in order.
- The athlete controls access and can see what the coach changed.

**Non-goals:** chat, payments, teams, several coaches editing together, push notifications, medical advice, generated
training, coach edits to logged training, creating an account for someone else.

**Anti-goals:** a UID or link giving access to someone's data; a silent change nobody can trace; a second planning
engine.

**Delivery:** one pull request containing everything below, switched on for everyone. Nothing changes for an account
with no coach and no automatic shift.

## 2. Approaches

| | Approach | Trade-off |
|---|---|---|
| **1. Chosen by the owner** | Coach area working directly on the athlete's data under a limited grant | Immediate and reuses existing services; needs careful rules |
| 2 | Coach prepares, athlete's app applies | Few rule changes; two copies, no training view |
| 3 | Server checks and saves changes | One control point; duplicates the plan validators |

## 3. What people see

### Coach: new screen `coach`, label "My athletes"

It sits in the overflow menu's Configure group and is visible to everyone. With no athletes it shows one line and an
**Invite athlete** button.

```text
My athletes                                  [Invite athlete]
  Athlete A   Today: Squat strength        Last trained: Wed
  Athlete B   Next: Full body A, Tue       Missed: 1
  Athlete C   Plan paused, needs you
  (invite)    Waiting, expires 8 Jan       [Copy link] [Cancel]
```

Opening an athlete shows a permanent bar, "Coaching: Athlete A", and three tabs. The coach's own screens never show
athlete data, and athlete data never appears without this bar.

| Tab | Contents |
|---|---|
| **Setup** | Goals, maxes, body weight, session length, training days, equipment, injuries, automatic shift on/off |
| **Plan** | Current plan by week; create, edit, move, paste plan JSON, copy plan JSON, restart after a pause |
| **Training** | Read-only: completed sessions with sets, missed sessions, check-ins, body weight; **Copy weekly export for AI** |

### Athlete

- Opening an invite link shows, after sign-in or sign-up, who is asking and what they can see and change. The athlete
  types the name the coach will see, then chooses **Accept** or **Decline**.
- With an active coach, the onboarding wizard is not shown and the app opens on **Home**, not Check-in. Check-in stays
  available as a prompt. Existing red-flag and safety pauses still apply.
- Home shows a small dismissible line after a coach change ("Your coach updated your plan") and after a shift.
- Preferences gains a **Coach** section: coach name, what they can access, recent changes, **Remove access**.

### Consent text (version 1)

> **{coach}** wants to coach you.
> They can **see** your plan, logged training, goals, maxes, body measurements, nutrition, check-ins (including
> illness, pain and injury answers) and synced recovery data.
> They can **change** your plan, goals, maxes, training setup and schedule, without asking each time.
> They **cannot** change what you logged, your password or your device connections.
> You can remove access at any time. They may keep what they have already seen or copied.

## 4. Data

All documents are new unless stated. Timestamps the rules compare are Firestore timestamps set to `request.time`.

| Path | Fields | Writers |
|---|---|---|
| `coach_invites/{code}` | `coachUid`, `coachName` (≤80), `status: open/accepted/cancelled`, `createdAt`, `expiresAt`, `acceptedBy`, `athleteName` (≤80) | coach creates and cancels; athlete accepts |
| `users/{athlete}/coach_grants/{coachUid}` | `userId`, `coachUid`, `coachName`, `status: active/revoked`, `consentVersion: 1`, `inviteCode`, `grantedAt`, `revokedAt` (null while active), `lastChangeId` (null on first acceptance, kept on re-acceptance) | athlete; the coach may only set `lastChangeId` or end their own access |
| `users/{athlete}/coach_changes/{changeId}` | `userId`, `coachUid`, `area: goals/setup/maxes/plan/schedule`, `summary` (≤200), `createdAt` | coach, create only |
| `users/{athlete}/coaching_settings/profile` | `userId`, `autoShiftEnabled`, `trainingDays` (weekday list, 1–7), `createdAt`, `updatedAt` | athlete and coach |
| Plan placement overlay (existing) | unchanged | as today, plus coach |
| `.../revisions/{revision}/placement_meta/current` | `userId`, `planId`, `revision`, `placementUpdatedAt`, `setBy` (map of session id to `coach` or `auto_shift`), optional `autoShift: { missedSince, shiftedOn, eventId }` | athlete and coach |
| Placement history event (existing) | adds optional `origin: athlete/coach/auto_shift` and `changedBy` (UID) | as today, plus coach |

- `code` is 128 random bits from `crypto.getRandomValues`, encoded as 32 lowercase hex characters. Invites expire after
  7 days and work once.
- Accepted invites are the coach's athlete list. The grant alone gives access. If its status is `revoked`, the row reads
  "Access ended".
- A missing `coaching_settings` document means automatic shift is off and every weekday is allowed.
- A missing `origin`, or a session missing from `setBy`, means the athlete, so existing history and exports do not change.
  `setBy` records who last set that session's date; a later move by the athlete removes the entry.
- `placement_meta` is a separate document so the previous app version can still read every overlay. It is written in the
  same transaction as the overlay, and is ignored when `placementUpdatedAt` differs from the overlay's `updatedAt`.
- Maxes written by a coach use the existing `coach` value of `estimated1RmSources`, which already protects them from
  being replaced by estimates.

## 5. Access rules

| Who | Result |
|---|---|
| Owner | Unchanged |
| Coach with an active grant | Reads and writes below |
| Revoked coach, other signed-in user, signed-out | Denied everywhere, including lists |

**Coach may read:** `goals`, `fixed_activities`, `constraints`, `preferences`, `trainingSettings`, `coaching_settings`,
`coach_changes`, their own grant, `external_plans` and everything below it, `plan_blocks`, `intent_blocks`,
`schedule_window_manifests`, `schedule_windows`, `session_occurrences`, `execution_prescriptions`,
`session_definitions`, `session_executions` and its entries and rest events, `session_execution_locks`, `strength_sessions`, `session_responses`, `activities`,
`performedTrainingOccurrences`, `performedOccurrenceSourceLinks`, `daily_subjective_checkins`,
`daily_recovery_snapshots`, `anthropometry_entries`, `nutrition_days`, `flag_evaluations`, `measurement_protocols`,
`assessment_attempts` and trials, `metric_observations`, `outcome_evaluations`, `competition_outcomes`.

Revisions nested under a listed collection are included: session definitions, intent blocks, measurement protocols,
metric observations and outcome evaluations. Rules do not cascade, so each needs its own condition.

**Everything else stays owner-only.** That includes `connections`, Garmin queues and requests, `decision_journal`,
`daily_recommendations`, health-anomaly records, and identity passports.

**Coach may write, always with a `coach_changes` record in the same commit:**

| Collection | Allowed |
|---|---|
| `goals` | create, update (archive instead of delete) |
| `trainingSettings/profile` | update |
| `preferences/profile` | update, limited to `performanceProfile`, `defaultWeekdayTimeMin`, `defaultWeekendTimeMin`, `updatedAt` |
| `coaching_settings/profile` | create, update |
| `external_plans`: header, revision, activation, placement, placement history | same operations as the owner, except delete |

**How attribution is enforced.** A coach write passes only if the same commit sets the grant's `lastChangeId` to the id of
a `coach_changes` record that **did not exist before**, exists afterwards, names this coach, and has the area that matches
the collection being written. Records are never edited, so an old one cannot cover a new write. The grant must have been
`active` before the commit. The rules cannot check that `summary` is accurate.

**Accepting** is one atomic batch: the grant becomes `active` and the invite becomes `accepted`. Each side's rule checks
the other with `getAfter`. The rules reject an expired, used or cancelled invite, and a coach accepting their own.
After revocation, a new invite is needed.

## 6. Automatic shift

### When it runs

In the athlete's app, before Home loads the day's plan, and again when the date changes while the app is open. It runs
only when `autoShiftEnabled` is true, the app is in ledger mode, and the device is online. There is no background job:
if the athlete does not open the app, nothing moves, and the coach's list shows the missed session.

### What counts as missed

A `planned` or `moved` session dated before today (Warsaw), on or after the revision's effective date, with no evidence
that it was started or done. Evidence is any of:

- an execution in any state for the same plan and session id, in any revision;
- a planned-to-performed link;
- placement status `completed`.

If any evidence read is incomplete, nothing moves. If an unlinked activity of the same kind exists on that date, the app
asks "Did you do {session} on Monday?" instead of moving it.

A missed session authored with `ifMissed: drop` is dropped, not moved. The other two values both mean "move" while
automatic shift is on. A missed `fixed` session stays where it was.

### How dates are chosen

Sessions sharing a date move as one group. A **slot** is a date on an allowed training day that is not an authored rest
day, does not hold an open fixed activity, and does not hold a fixed, started or completed session.

1. Take every unstarted movable group from the first missed one onward, in date order.
2. Put the first on the first slot on or after today.
3. Put each later group on the first slot that meets all of these:
   - at least as many slots after the previous group as it had originally (minimum 1);
   - at least 2 calendar days after the previous group, if they were originally 2 or more days apart;
   - not earlier than its current date.

Examples, week of Monday 2027-01-04, sessions A, B, C, D:

| Case | Original | App opened | Result |
|---|---|---|---|
| Any day allowed | Mon, Wed, Fri, next Mon | Tue | Tue, Thu, Sat, next Tue |
| Mon/Wed/Fri only | Mon, Wed, Fri, next Mon | Tue | Wed, Fri, next Mon, next Wed |
| Tuesday is an authored rest day | Mon, Wed, Fri | Tue | Wed, Fri, Sun |
| A and B both missed | Mon, Wed, Fri | Thu | Thu, Sat, next Mon |
| Consecutive days | Mon, Tue | Tue | Tue, Wed |

### When it stops and waits for the coach

| Reason | Condition |
|---|---|
| `long_gap` | 7 or more days since the first missed date of the current run |
| `event` | a session before an event would land on or after it |
| `no_room` | a session would land more than 14 days after the plan's last week, or on a date governed by a later revision |

Nothing is written. The athlete sees "Your plan is paused. Your coach will restart it." The coach sees "Plan paused,
needs you" and can **Restart from** a chosen date, which runs the same rule from that date, or edit the plan. Without an
active coach, the athlete gets the same restart control.

`missedSince` records the start of a run of missed days, so moving a session daily cannot hide a long gap. It carries
over from shift to shift. It resets when a session is completed on or after it, or when anyone moves or restarts the
plan by hand.

### Undo

After a shift, Home shows "Monday was missed, so your plan moved." with **I did it**. This restores the dates from
before the shift, marks the chosen session `completed` on its original date, and re-runs the rule for anything else
still missed. It works until something else changes the placement. After that, the normal move controls apply.

## 7. Coach plan editing

- **Create:** title, Monday start date, number of weeks, then add sessions to days.
- **Session:** the existing `ManualSessionBuilder` form for warm-up, exercises, sets, reps, load, RPE or RIR, rest and
  notes, plus day, priority, sport and expected duration. Sessions and whole weeks can be copied.
- **Publish:** creates a new immutable `external-plan@6` revision through the existing import path, so all existing
  validation applies. Drafts stay in memory; leaving with unsaved changes asks first.
- **Effective date:** today, or tomorrow if the athlete has already started something today.
- **Keeping moves:** a new revision normally resets moved sessions. The editor therefore starts from the dates
  currently shown, lays out missed and paused sessions from the effective date, and writes those dates into the new
  revision. Completed sessions keep the date they were done.
- **Length:** if the shown dates no longer fit in 26 weeks, publishing is blocked with "This plan is now longer than 26
  weeks. Remove sessions or start a new plan."
- **Conflict:** if the plan changed since the editor opened, publishing fails with "The plan changed. Reload and
  reapply", and the draft is kept.
- **Paste JSON** uses the existing importer and preview. **Copy JSON** gives the plan with current dates, ready for an
  external AI.
- Intent blocks in a pasted plan are stored with the revision but not activated by a coach. The preview says so.

## 8. Failure behaviour

| Situation | Behaviour |
|---|---|
| Grant revoked while the coach is working | Next read or write is denied; re-read the grant, and if it is not active clear the screen and show "Access ended" |
| One area cannot be read while the grant is active | Show an error for that area only |
| Shift check slow or failing | After 5 seconds or an error, open Home with the stored dates; retry next time |
| Shift finishes after that timeout | Reload the plan |
| A session starts while a shift is pending, on any device | Whichever saves first wins. A started session is never moved, and a session that has just moved cannot be started on its old date: show "Your plan just changed" and reload |
| Two devices shift at once | The second sees the changed overlay, recalculates and writes nothing |
| Coach offline | Saving is disabled |
| Athlete's preferences or setup not created yet | "Ask them to open the app once" |
| Overlay unreadable | No shift; existing repair card |

## 9. Privacy and safety

- Invite links contain only the random code. Never put names, UIDs or health data in URLs or logs.
- Athlete data must not be written to the coach's `localStorage`. Retained reads are released when leaving an athlete.
- Consent names illness, injury and recovery data explicitly.
- Existing red-flag pauses still stop a session, whoever wrote the plan. A coach cannot clear one.

## 10. Calls made here, for the owner to check

1. A grant lasts until removed; there is no yearly renewal.
2. The coach can see check-in answers about illness and pain, and recovery data, because the weekly export uses them.
3. A shifted plan can finish up to 14 days late instead of dropping sessions.
4. The pause comes after 7 days.
5. Any user can act as a coach; there is no approval list. They still need each athlete's consent.
6. A coached athlete can start a session without a check-in, as anyone can in ledger mode today. The red-flag pause works
   only after they answer the check-in, so Home keeps prompting for it.

## 11. Left to the builder

Component structure, styling within [`ui-ux.md`](../../standards/ui-ux.md), exact wording outside the consent text, and
file splits.

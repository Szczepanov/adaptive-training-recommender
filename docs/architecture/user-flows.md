# User flows

Living reference for how navigation and user flows work today. Cross-cutting UI/UX quality
requirements live in [`docs/standards/ui-ux.md`](../standards/ui-ux.md); design rationale
belongs in ADRs and implementation plans. This document describes current behaviour. When
this document and code disagree, the code wins.

## Source map and maintenance contract

Use the concrete paths below when checking this document. Prefer these source-of-truth files
over inferred component names or historical plans.

* `app/src/types/navigation.ts` `Screen` — the complete in-app route type.
* `app/src/main.tsx` — mounts `AuthProvider` and `AccountScopedApp`.
* `app/src/AccountScopedApp.tsx` `AccountScopedApp` — keys the `App` subtree by Firebase
  `uid` so account transitions replace account-scoped React state.
* `app/src/App.tsx` `App`, `loadDecisionInput`, `handleNavigate` — route state, daily
  auto-routing, global overlays/banners, screen rendering, and session launch plumbing.
* `app/src/types/screenRoute.ts` — private `?screen=<screen>` URL parsing and safe route
  resolution used by browser history.
* `app/src/engine/adapters.ts` `mapCheckinToSubjectiveInput` — the explicit boundary
  between persisted daily check-in fields and decision-facing subjective inputs.
* `app/src/components/Header.tsx` `Header` and `app/src/components/MobileNav.tsx`
  `MobileNav` — desktop and mobile navigation chrome.
* `app/src/contexts/AuthContext.tsx` `AuthProvider` — Firebase auth phase and background
  first-use/default-data initialization.
* `docs/standards/ui-ux.md` — normative accessibility, responsive, navigation, interaction,
  content, and verification quality bar for any flow change.
* `docs/architecture/morning-decision-ux.md` — Home disclosure, confidence, and
  alternatives contracts.
* `docs/architecture/account-scoped-ui-state.md` — account-isolation invariant.
* `docs/architecture/session-execution.md` — saved-template and structured-session
  lifecycle.

This file intentionally references symbols rather than line numbers. If navigation changes,
update this document in the same PR.

## Global shell

By default (`ledger` mode, ADR-0052 Phase 2), Home's `LedgerTodayCard` shows today's imported
sessions as authored, renders D-FLAGS (`FlagStrip`) and launches them. Plan (`PlanView`, imported
`ExternalPlanWeek` tab only) and `WeekAheadStrip` show imported placements without flags or a
launch action. None of these surfaces runs recommendation-engine evaluations or writes
`daily_recommendations`. Legacy engine recommendations (`MorningDecisionCard`, `ai_forecast`,
`AdherencePrompt`) remain available as a rollback via **Preferences → Advanced: legacy engine
recommendations** (`engineRecommendationsEnabled: true`).

`App.tsx` keeps a `Screen` value in React state and mirrors safe top-level destinations to the
private `?screen=<screen>` query parameter. `handleNavigate` pushes a browser-history entry;
Back and Forward reconcile that entry into app state without reloading. A valid deep link is
applied after authentication and daily check-in routing. Unknown destinations resolve to
Home. An incomplete or stale check-in routes to Check-in at startup unless a workout is in
progress. Once the athlete skips to the dashboard, Back and Forward restore the routes already
visited without reapplying the startup check-in gate. The screen route is not an authorization
boundary and does not expose user data.

### Detailed daily checks

Home and the session preview share `FlagStrip`. Measurements, matched injury restrictions,
movement evidence and missing-data states remain visible by default. Only the general
**Evaluation rules** explanation starts collapsed. Athlete-facing labels distinguish an
active finding, no matching restriction and an incomplete assessment; a clear flag is not a
general safety clearance. ADR references, release-gate identifiers and raw boolean status
suffixes belong to diagnostics rather than this presentation. Underlying evaluations and
exports retain their existing technical contracts.

The sticky header and mobile navigation use opaque backgrounds so scrolling evidence does
not compete with their labels.

### Manual activity details and lap observations

Every Garmin activity in Data → Activities offers **Fetch activity details** (or
**Refresh activity details** once laps exist), including Elliptical and aerobic-base
activities excluded by automatic enrichment. It queues a targeted request for the
background Garmin poller, normally checked within 15 minutes. Queued, processing,
failed and delayed states remain visible, with retry after failure or delay. Completion
reloads the activity window; Garmin may return no laps. Imported laps show average and
maximum HR separately, with missing values left blank. The request preserves Garmin's
classification, summary, sync provenance and separately stored manual annotations.

In Data → Activities, **Edit activity details** records optional whole-activity RPE
(1–10) and actual equipment for any activity type, including activities without laps.
The original Garmin type remains visible: an airbike recorded using Elliptical can be
labelled "Airbike — Rogue/Assault" without changing its modality or intensity.

Recorded laps expose **Edit watts / RPE** for independently recording optional average
watts and lap RPE. Whole-activity effort is never inferred from lap effort. Unknown
warm-up, rest and cooldown values stay missing, and clearing one field preserves the
other. Provider duration, heart rate and original power remain intact and manual values
are labelled separately. Both activity read models share `ActivityDetailsEditor` and
`ActivityLaps`; failed reads offer Retry and failed saves preserve entries.

`activityAnnotationService` stores user-scoped details in
`users/{uid}/activity_annotations/{activityId}` and per-lap observations in its `laps`
subcollection, separate from provider ingestion. Activity documents contain explicit
nullable `rpe` and `equipmentLabel` fields with `source: 'manual'`; lap documents contain
`lapIndex`, nullable `averagePowerWatts` and `rpe`, and the same source marker. Empty lap
annotations are deleted. Existing RPE from `activity_overrides` is displayed only until
the athlete saves a details record; explicit null prevents a cleared RPE from reappearing.
The reclassification dialog preserves legacy RPE but no longer invents a default effort.

These annotations are display-only: they do not change recommendation inputs, Garmin
telemetry, or activity/context exports. No policy-version change or migration is required.
Deploy the annotation security rules with the frontend. Rolling back the UI leaves
annotations intact; the original provider records are never rewritten.

### Authentication and account isolation

`AuthProvider` resolves `AuthPhase` (`CHECKING` / `LOGIN` / `AUTHENTICATED`) via Firebase
`onAuthStateChanged`.

* During `CHECKING`, `LoginScreen` renders the authentication-checking state.
* During `LOGIN`, `LoginScreen` renders the sign-in/create-account/reset/Garmin-auth UI.
* With `?invite=<code>` in the address and a signed-in user, `AccountScopedApp` shows `InviteConsent`
  instead of `App`. The code stays in the address through sign-in and sign-up, and is removed once the
  invite is accepted or declined.
* During `AUTHENTICATED`, `App` becomes available after the initial daily route is resolved.
* `initializeUserData` runs in the background after an authenticated Firebase user is
  observed. It ensures default preferences exist and asks `trainingSettingsService` to
  create/migrate the typed training-settings profile. Authentication itself does not wait
  for this initialization to finish.
* `AccountScopedApp` keys `<App>` as `user:${uid}` (or `anonymous` while unauthenticated),
  replacing the whole account-scoped UI subtree when the authenticated identity changes.
  `App` also keeps explicit reset/cancellation guards as defense in depth for asynchronous
  work and date-scoped state.

See `account-scoped-ui-state.md` for the invariant and regression scenario.

### Initial and daily auto-route

`App.tsx` `loadDecisionInput` reads coach status and composes
`decisionComposer.composeDailyDecisionInput(userId)` while checking for a saved workout.
The automatic plan shift waits for the workout lookup, and the first authenticated screen waits
for those results. See [Coaching and the automatic shift](#11-coaching-and-the-automatic-shift).

* A workout in progress opens the requested route or Home with the existing Resume action.
* A complete check-in for today opens the requested route or Home.
* A missing or incomplete check-in opens Check-in, including after invite consent and before a coach publishes a plan.
* **Skip to Dashboard** dismisses the prompt for the visit. Check-in remains available from Home and navigation.
* If initial composition fails and no workout is in progress, Check-in reads its own daily
  document and still allows return to the dashboard.

Until the first route for the current `uid` is known, `App` shows
`Loading today's check-in status...`, preventing a transient Home render before the check-in
gate is known.

A return to a visible app on Home checks again when today's check-in is missing, incomplete, or
unknown. A new calendar day is re-evaluated on Home or Check-in on window focus, visibility
change, and a 60-second interval.
The app preserves active workouts and other screens when it returns to the foreground.

`handleNavigate` updates the route, writes the safe screen query to browser history, and closes
the desktop Settings menu and mobile More drawer. On browser Back from an active structured
session, the persisted execution remains in progress and the app returns to the preceding
history route. If that route is Testing but the session is an ordinary structured workout,
the app returns Home so the Resume action is available. Home shows its Resume action whenever
it is the destination; Forward restores the runner. The athlete can also leave and resume
through the same persisted execution.

### Onboarding overlay and resume banners

`OnboardingWizard` is an overlay, not a `Screen`. It appears when all of these hold:

* onboarding is not dismissed for the current user; and
* the composed decision input has zero active goals; and
* the account has no active coach.

Successful onboarding writes training settings, the training-intent profile, and (if the
athlete is still goal-less) an active goal before `onCompleted` stores the per-user browser
dismissal key. Skip persists only that dismissal key — it never creates a goal and never
writes training settings — and is logged to local usability telemetry as a skipped wizard
completion with the stage where Skip was chosen only after the dismissal actually completes.
When browser storage blocks a durable Skip, the wizard stays open with guidance and does not
fire `onCompleted` or completion telemetry yet. `Continue for this session` explicitly accepts
a session-only dismissal, records one skipped completion against the original blocked stage,
and closes the current wizard without pretending that durable storage succeeded. A skipped
(goal-less, dismissed) account can re-launch the wizard from the Coach Preferences surface,
which clears the dismissal key and reloads; the relaunch action is disabled while Coach
Preferences has unsaved edits so the reload cannot silently discard them. A blocked
`localStorage` write alone does not make a successfully onboarded athlete loop forever,
because the active-goal gate also suppresses the overlay.

`App` can also render two resume/cleanup banners above `<main>`:

* an open legacy Strength v1 document can be closed by transitioning it to `abandoned`;
* an in-progress structured execution can be resumed in `sessions` or `testing`, depending
  on its resolved `SessionIntent` or the in-progress assessment attempt linked to its
  occurrence. Running assessment attempts take precedence over newer scheduled attempts.

The desktop `Header` is hidden while a structured runner is in progress. `MobileNav` is
hidden during `checkin` and while a structured runner is in progress.

## Screens

The complete `app/src/types/navigation.ts` `Screen` union is:

`home` | `checkin` | `goals` | `constraints` | `preferences` | `data` | `plan` | `brief` | `sessions` | `testing` | `coach`

| Screen | Main component | Current responsibility |
|---|---|---|
| `home` | `Home` | Today's adaptive recommendation, alternatives, adherence/follow-up, and week-ahead context |
| `checkin` | `DailyCheckin` | Subjective recovery, safety/tissue context, and today's availability |
| `goals` | `Goals` | Goal and target-event CRUD used by periodization/taper logic |
| `constraints` | `TrainingSettings` | Hard training setup: equipment, safety limits, time/location, injury constraints |
| `preferences` | `Preferences` | Soft coaching preferences, planning intent, capabilities, and provider connections |
| `data` | `DataView` plus anomaly/identity cards | Telemetry/context inspection and export; Activities also exposes explicit corrective writes such as reclassification/source unlinking/manual linking |
| `brief` | `DataView` with `initialTab="brief"` | Export context for AI through the same component with a different entry tab |
| `plan` | `PlanView` | Seven-day coach-plan versus adaptive-forecast view and plan editing/import |
| `sessions` | `SessionRunner`, `SessionJsonImport`, `ManualSessionBuilder` | Execute, import, build, and manage structured sessions/templates |
| `testing` | `TestingWorkflow` | Locked protocol assessments and raw observation capture |
| `coach` | `CoachHome` | The people this account coaches, their invites, and each athlete's workspace |

There are no dedicated `login` or `onboarding` routes; both are conditional renders.

## Navigation chrome

Desktop and mobile share the same top-level destinations (#482): the daily-loop
primaries `home`, `checkin`, and `plan`, plus a `More` overflow. Every `Screen`
remains reachable on both form factors; only prominence differs by placement.

| Screen | Desktop `Header` | Mobile `MobileNav` |
|---|---|---|
| `home` | `Home` plus brand → Home | Bottom `Home` |
| `checkin` | `Check-in` | Bottom `Check-in` |
| `plan` | `Plan` | Bottom `Plan`, also listed under More → Train |
| `sessions` | More → `Sessions` | More → `Sessions` |
| `testing` | More → `Testing` | More → `Testing` |
| `goals` | More → `Goals` | More → `Goals` |
| `data` | More → `Data` (refreshes decision input first) | More → `Data` (refreshes first) |
| `brief` | More → `Export Context for AI` (refreshes first) | More → `Export Context for AI` (refreshes first) |
| `constraints` | More → `Training Setup` | More → `Training Setup` |
| `preferences` | More → `Coach Preferences` | More → `Coach Preferences` |
| `coach` | More → `My athletes` | More → `My athletes` |

Every label above renders from `navigation.ts` `SCREEN_LABELS`, the single source of
truth shared by `Header`, `MobileNav`, and each screen's heading (#485).

Current chrome details worth preserving when changing navigation:

* Both shells demote the same eight destinations into the same intent groups —
  Train (`Sessions`, `Testing`, plus `Plan` for group completeness), Configure
  (`Goals`, `Training Setup`, `Coach Preferences`, `My athletes`), Understand (`Data`,
  `Export Context for AI`). The grouping model is `navigationGroups.ts`
  `DRAWER_GROUPS`, shared by `Header` and `MobileNav`, so group titles and order cannot drift
  between shells; destination labels still render from `navigation.ts`
  `SCREEN_LABELS`. The mobile drawer shows short descriptive sub-copy per
  destination; the desktop More menu omits it for compactness. `Plan` stays
  listed under Train in the overflow on both shells so the Train group reads
  complete; the primary tab owns the active affordance on `plan`.
* Desktop active-state rule (`Header`): top-level links are active on their exact
  `Screen`; the More button is active for every overflow destination
  (`sessions`, `testing`, `goals`, `constraints`, `preferences`, `coach`, `data`,
  `brief`) but not on `home`, `checkin`, or `plan`; each More menu item is
  active on its exact `Screen`.
* Mobile active-state rule (`MobileNav`): bottom tabs are active on their exact
  `Screen` (`home`, `checkin`, `plan`); the More tab is active for every other drawer
  destination (`goals`, `constraints`, `preferences`, `coach`, `data`, `brief`, `sessions`,
  `testing`); each drawer item is active on its exact `Screen` within its group and the
  selected destination exposes `aria-current="page"`. Opening the drawer while on `plan`
  therefore shows Train → `Plan` current alongside the current bottom Plan tab.
* Only desktop renders `GarminSyncBadge` beside the brand.
* Both menus show a non-clickable `Build {label}` entry followed by a clickable `Sign Out`.

## User flows

### 1. Sign-in

Entry is automatic whenever auth is not authenticated.

`LoginScreen` has four modes:

1. `sign-in`: email/password through `emailAuthService.signIn`.
2. `sign-up`: email/password/confirmation through `emailAuthService.signUp`; account-exists
   errors use non-enumerating copy.
3. `forgot-password`: `requestPasswordReset` with a uniform "If an account exists..."
   confirmation.
4. `garmin`: Garmin credentials through `garminAuthService.startLogin`; an MFA challenge,
   when required, completes through `completeMfa`, then Firebase signs in with the returned
   custom token.

Success is observed by Firebase auth; no explicit screen navigation is required.

Potential confusion: "Sign in with Garmin" is an app-authentication method, while Garmin
connection controls under Preferences link wearable data for sync. They are separate tasks.

### 2. First run / onboarding

Entry is the automatic overlay described above: authenticated, not dismissed, and no active
goals.

The wizard is:

`Welcome` → `Focus` → `Equipment + sport access + exercise days` →
`Generate Today's Recommendation`.

Completion writes in deliberate order:

1. `trainingSettingsService.updateTrainingSettings`;
2. `trainingIntentProfileService.upsert`;
3. `goalService.createGoal` only if no active goal exists;
4. `onCompleted`, which stores the account-scoped dismissal flag and reloads decision input.

Failures remain in the wizard with selections intact for retry. Creating the goal last keeps
"has an active goal" from suppressing onboarding before the settings/profile writes have
succeeded.

### 3. Daily core loop

Typical path:

`checkin` → `home` → optional `sessions` → `home`.

1. If today's subjective check-in is incomplete and no workout is in progress, initial/daily routing selects `checkin`.
2. `DailyCheckin` saves today's check-in and then refreshes decision input before navigating
   to `home`.
3. `Home` composes/evaluates the current decision, applies fail-closed source and wearable
   gates, persists the recommendation, and presents the morning decision. A failure in a
   required same-day planning source withholds the recommendation but keeps already-composed
   non-decision dashboard context (for example recovery/check-in data) visible with Retry and
   any known repair action. Secondary projections such as the next-day forecast are fail-soft:
   their failure clears only that projection and never replaces an otherwise valid same-day
   dashboard with a global load error.
4. Choosing a structured session resolves its stored definition before navigating to
   `sessions`. Resolution failure rejects the launch rather than silently stranding an
   occurrence claim.
5. Completing or abandoning the structured runner returns through its `onClose` path to
   `home`.
6. Later-day/adherence/tissue follow-ups feed subsequent decisions without becoming a second
   route system.

A stale intraday decision/claim is handled by reloading the complete decision context rather
than partially applying an obsolete write.

### 4. Check-in

`DailyCheckin` groups four kinds of work:

1. pending next-morning/tissue follow-ups from previous training;
2. subjective recovery ratings;
3. health/safety, physical-work, and local-tissue context;
4. today's time availability and optional modality preference.

Garmin context is deliberately hidden until the first complete subjective submission to
reduce anchoring on wearable values. The normal submit path saves and returns to Home;
Back/Skip can return without saving. Partial daily documents can exist, but baseline logic
uses its own completeness rules rather than treating every partial save as a valid subjective
baseline point.

The progress header deliberately distinguishes editable form state from saved state. Recovery,
Safety, and Availability are derived from the last successfully persisted daily check-in, so
prefilled defaults or unsaved edits cannot appear complete. Follow-ups reflect the outstanding
review queue and clear only after a follow-up save succeeds (or the athlete explicitly skips
that prompt for the current visit).

Home and Check-in share `responses/followupSchedule.ts`
`resolvePendingNextMorningFollowups` as the next-morning due-state authority. Manual tissue
state uses the same `deriveTissueSeverity` semantics as the injury policy, while completed or
abandoned structured executions contribute additional candidate regions from their catalog
facets. Execution-history reads are fail-soft so a temporary history failure cannot hide a
manual tissue follow-up. The queue is region-level: multiple relevant sessions for the same
region produce one tissue question. Session linkage is written only when prior manual
attribution identifies the source or exactly one session is otherwise plausible; ambiguous
multi-session attribution remains unlinked/unknown. The singular
`RegionTissueResponse.sourceSessionRef` compatibility bridge is never used to overwrite a
different existing attribution. A saved
`nextMorningReaction` closes that region for the date; skipping persists neither a response
nor a synthetic normal value.

Daily availability has a deliberately narrow decision boundary. `mapCheckinToSubjectiveInput`
consumes `availability.timeAvailableMin` as today's time input and
`availability.preferredModalityToday` as the optional modality request. The persisted legacy
fields `availability.indoorOnly` and `unusuallyLimitedTime` remain readable/writable for
compatibility but are not current decision inputs. `DailyCheckin` therefore does not present
them as authoritative controls; ordinary edits preserve their stored values rather than
deleting or migrating them. Any future UI that re-exposes either field as a constraint must
first add matching engine authority and update this contract.

The hard `painOrInjury` checkbox is similarly narrower than graded local tissue response: it
means active pain/injury that should strongly restrict training. Stiffness or movement changes
that do not rise to that hard flag belong in `tissueResponses`; opening or editing the local
tissue disclosure must not require setting `painOrInjury`.

### 5. Structured sessions

`App.tsx` uses `sessionAuthoringMode` to switch the `sessions` route between:

* `SessionRunner`;
* JSON import; and
* manual session building/editing.

The runner restores an existing execution when applicable, otherwise exposes saved/custom
and built-in definitions, executes the selected prescription, records performed entries, and
finishes through the completion flow. `App` wraps the runner and `StrengthOverloadHistory` in
`SessionHistoryTabs` (#726):

* With no session in progress, history renders below the picker.
* While a session is `in_progress`, a Session | History tablist appears. It defaults to
  Session each time a session starts and follows the WAI-ARIA tabs pattern (roving
  `tabIndex`, arrow/Home/End keys).
* Both panels stay mounted (`hidden`, never unmounted), and the session panel keeps one
  stable position in the tree. So neither starting a session nor visiting History remounts
  the runner or resets its timers and inputs.

Inside the runner, the active exercise shows a compact "Last time" line
(`workouts/overloadHistory.ts` `resolveRunnerLastTime` / `formatLastTimeComparison`).
It gives the most recent earlier *completed* session's date, its heaviest working set
labelled as such, and the working-set count. An abandoned attempt is never "last time".
With no earlier completed log it says "No earlier log of this exercise in the last 90 days"
(the history window, `OVERLOAD_HISTORY_WINDOW_DAYS`). It renders only once history has
loaded cleanly for that exact exercise, so loading, an error or an unreadable session
record shows nothing rather than a false claim.

The weight prefill has its own gate (`resolveRunnerPrefillSet`) and keeps its earlier rule:
the latest earlier session of any state. A hidden line therefore never removes the prefill.
The runner's history read reloads once an execution in that runner finishes, so a companion
session started without a remount sees it. It does not reload on every start or restore.
The History tab's own table (`StrengthOverloadHistory`) loads once per Sessions screen mount.

The runner, the tablist and the History panel share one deliberate column capped at 720 px,
the same as the no-session picker, at full width below that (#725).

An in-progress structured execution is global account state for resume purposes. A stored
prescription that cannot be resolved is fail-closed instead of allowing a second session to
start over ambiguous execution state. The degraded runner retains the execution and entry evidence, pauses logging and new starts,
and offers Retry recovery. Resume uses pinned prescription bytes and accepted queued diary
receipts; it never substitutes current source content or reconstructs an in-flight rest.
Broader recovery navigation remains follow-up work under #723.

### 6. Week plan

`PlanView` loads the decision context together with fixed/imported plan data, applies the
same safety/data-availability principles as the daily recommendation path, and renders the
week architecture.

When an imported plan exists, the screen presents both:

* the coach-authored plan (`ExternalPlanWeek`), including athlete moves and the missed/replace flow; and
* the AI adaptive forecast (`WeekAheadStrip`).

Without an active imported plan, the evergreen/adaptive forecast remains available and the
screen offers plan import/revision. The screen also renders schedule-overlay context.

**The week.** Seven days from today are columns (a vertical list below 1024px). Rows are only the
order of sessions within a day: one row, or more when a day holds several. A screen reader hears
the day and "session 1 of 2" on each. Expanded workout details open at full width below the week.

**Moving a session** ([ADR-0056](../adr/0056-athlete-session-moves-and-day-order.md)). Each open,
movable, not started session dated today or later has a **Move** button and a drag handle. The panel
chooses the day, the position on an occupied day, and an optional reason. Dragging shows where the
session would land, or why it cannot; Escape and a cancelled pointer abandon it. Both save the same
way, to the plan that governs the session, which may be a plan that has not started yet. The result
is announced in a status line and focus returns to the session. A change of order alone is not a
date move. The order is the same on Home and in the outlook. A session moved before a plan's first
day appears on that day, and can be started there, when no other plan governs it.

A revision may declare which earlier sessions its sessions replace (`replacesSessionId`). The
import preview lists each declared replacement under the calendar and authority preflight, as a
finding the athlete acknowledges before **Import this plan**. An invalid declaration blocks the
import and says which session to correct. A replaced session dated before the revision's effective
date is allowed: its finding says the earlier session will still be recorded as replaced (and,
when its date is before today, that its date has passed), and import stays disabled until the
athlete acknowledges it (#1189).
On import, each replaced session is marked as replaced on its existing date in the previous
revision, with a link to its successor (#1172).

When the athlete marks a session missed or reschedules it, the proposal panel in
`ExternalPlanWeek` offers an optional reason (`PlacementReasonPicker`): a fixed list (time,
fatigue, pain, equipment, travel, other) plus a short note. **Drop it**, **Move to …** and
**Choose another day** all save it on the moved or dropped assignment, so the overlay and its
placement-history event carry it in the same write. Leaving it empty saves `reason: null` (asked,
left blank). A note typed with no code is filed under `other`. The ledger export reports it
(ledger export Phase 3C). A move also records `movedFrom`, the date the session was shown on just
before the move (on a first move, its plan date as placed), so the export can tell a missed moved
session from one attempted on that earlier date.

When only the stored placement overlay (the athlete's moves) is unreadable, `PlanView` still
shows the coach plan, at the plan's own dates. `PlacementOverlayRecoveryCard` warns that
earlier moves could not be read and that saving a move or resetting replaces them. **Reset
moves** asks for confirmation, then saves an empty overlay. A normal move also saves over the
unreadable overlay. Either save records the replaced state as invalid in placement history
(#1172). While the overlay is unreadable, the coach-week critique and `PlanAuthorityBanner`
are withheld, because today's coach session is not known. A plan or revision that is itself
invalid still blocks the week and offers corrected-plan import. So does an overlay that names
another owner. That is a security signal, which saves refuse, so no repair is offered. Home,
the Context Brief and the recommendation engine still treat an unreadable overlay as an
unreadable plan. Focus moves to Cancel when the reset confirmation opens, and returns to Reset
moves after Cancel or a failed reset.

Current verdict banner: `WeekAheadStrip` intentionally starts at tomorrow, so `PlanView`
keeps the same-day ranked adaptive recommendation that seeds that forecast separately. When
that today recommendation genuinely disagrees with an occupying coach session or an explicit
coach rest directive, `PlanAuthorityBanner` points to Home as the authoritative today-decision
surface; agreement, unplanned coach days, and insufficient comparison data carry no verdict
copy.

### 7. Goals and target events

`Goals` supports active/archived/all filtering and goal creation/editing, pause/reactivate,
archive, and archived-goal deletion. Dated event goals carry event metadata used by
periodization/taper calculations, and the screen derives the current focus event/phase.

The event picker includes **Fitness race (HYROX) → HYROX Open Singles**. This registration
preserves `fitness_race / hyrox_open_singles` through persistence and `UserEvent.presetId`,
with generic demand guidance and the existing priority-based competition taper (or an
athlete-authored taper start). The form and saved goal explicitly disclose that HYROX-specific
workouts and plans are not yet available. No format-specific modality or exact-coverage
authority is granted by this registration.

Two implementation details matter to navigation work:

* paused goals appear only under `all`, because there is no dedicated paused filter; and
* `Goals` takes only `userId`; it owns no repair/deep-link navigation, and callers
  reach it through `App.tsx` `handleNavigate`.

### 8. Training Setup versus Coach Preferences

The two routes intentionally have different authority:

* `constraints` / `TrainingSettings` owns hard feasibility and safety inputs. Several
  controls persist immediately.
* `preferences` / `Preferences` owns softer coaching/planning preferences and connection
  configuration and uses an explicit save/reset model for editable preference state.

The distinction is architecturally important, but some concepts overlap in the UI:
equipment versus unavailable modalities, and hard time limits versus preferred/default and
per-day available times. Persistent environment setup is not duplicated as an authoritative
daily control: the check-in's legacy `indoorOnly` field is retained only for compatibility as
described above. Each overlapping section names its counterpart inline (`TrainingSettings`
equipment, time/location, and guardrail notes point at `Preferences`; `ModalitySections`
unavailable/avoided notes and the `StyleSections` default-duration note point back), and both
headers state their save model.

### 9. Data and AI export

`DataView` has nine tabs:

`Recovery` | `Activities` | `Strength History` | `Check-in` | `Goals` |
`Training Setup` | `Coach Preferences` | `Adherence` | `Context brief`.

Most of the surface is inspection/export. The Activities tab is the exception: it exposes
corrective actions (for example activity reclassification, and — when the canonical
Completed Workout read model is enabled with `VITE_TRAINING_OCCURRENCE_ACTIVITIES_POLICY=canonical-v1`
— unlinking a Garmin source from a structured workout, or manually linking a same-day
Garmin-only recording to a structured-only workout), so the screen must not be described as
strictly read-only. In that read model a structured strength workout shows its prescription,
every logged set (warm-up/work, reps × load, logged RIR/RPE) and actual vs. target rest, with the
linked watch recording's HR summary and HR zones alongside. Each workout card also carries a
"Source completeness" section: gaps and unreadable dependencies show a named notice, a collapsed
list always shows all eight failure-state checks, a failed window read is a named alert (never
an empty list), and "Copy source diagnostics" copies a bounded id/state/timestamp export. See
[`session-execution.md`](./session-execution.md) "Failure observability for canonical workouts".

The `brief` route is the same `DataView` component opened on `Context brief`, and it is
the canonical Export-for-AI surface. From the Data screen, the Context brief tab and the
Activities AI-export action deep-link to it (`App.tsx` `handleNavigate('brief')` via
`DataView` `onNavigateToBrief`) instead of duplicating its export. On the canonical `brief`
screen, the same Activities action returns to the local Context brief tab, so the legacy raw
clipboard exporter is not reachable there either. Only the `brief` screen renders the daily (2-day) / full (14-day) / diagnostic (14-day) brief
with char and token counts. The canonical surface supports clipboard copy plus direct Markdown
(`.md`) and JSON (`.json`) downloads, and **Export ledger (JSON)**.

In ledger mode (the default) the copied and downloaded Markdown is the compact ledger update
(`renderLedgerExportCompact`): `Today`, `Yesterday` and, when later sessions are planned,
`Upcoming` (the next 7 days for the daily preset, 14 for block planning), followed by the
non-measured sources, flags, facts, derived metrics, user context and coaching history.
Copying or downloading the Markdown does not advance the unchanged-context checkpoint: it only
holds the exported snapshot in memory (`useBriefCheckpoint` `recordExport`), bound to the account
and the chat label it was exported for. The checkpoint is stored on this device only when the
athlete then selects **Added to this chat** (`BriefConfirmChat`, `useBriefCheckpoint` `confirm` →
`confirmSnapshot`, merged by `mergeCheckpoint`); switching account or chat label drops the pending
confirmation, and a brief that is being rebuilt (date, preset, chat label or full-context change)
cannot be copied or confirmed (`isBriefStale`). The stored checkpoint is scoped by user, chat label
and purpose (`previousContextStorageKey`), so another chat or preset purpose starts from full
context. The next Markdown export for the same scope collapses unchanged items into one
`unchanged since <date>` line. The **Include full context** checkbox beside the preset toggle
prints them in full again. JSON downloads stay the full envelope and are never abbreviated.
In engine mode (the default-off rollback) Markdown is the legacy brief, and the JSON envelope
wraps that Markdown with preset, purpose, date-range and unavailable-source metadata; it is not a
second context schema and does not trigger additional athlete-data reads. The Data and
brief navigation entries refresh decision input before navigating. If `decisionInput` is null,
DataView shows `No data available` with Retry (recomposes via `App` `loadDecisionInput`) and
Back to Home, so the empty state is never a dead end even though the global navigation chrome
also remains available.

Each completed-workout card in Activities also has **Copy for AI** beside **Copy JSON**. It copies a compact
Markdown session report (`formatCompletedWorkoutMarkdown`: `# Session:` header, one `## <exercise>` section per step with
prescribed vs performed sets, choices, tempo and notes, and a final `ref:` line carrying the performed-occurrence id) built from the
same `completed_workout_v1` export. Right after a session is finished, Home's `LedgerTodayCard` offers **Copy session for AI** on
that completed session row (`LedgerSessionAiCopyButton`); it copies the same report, or says it is not ready yet if the workout
has not been saved to History.

The report states what it could not read rather than guessing (#1261). A prescribed step with no performed evidence reads
**Not performed** only when every logged entry was read and this device has no failed or unreadable diary saves; otherwise it
reads **Unknown** and a `set log:` line says why. Corrected choices stay listed (`choice (later corrected)`), a choice event
that never gained authority reads `choice (not applied)`, and a set done before a correction keeps its own choice
(`under earlier choice`). Choices that apply to no step get a `## Session choices` section. Responses are joined
through the workout's structured-execution source refs, never `SessionResponse.occurrenceId`; every window is listed as
recorded, `not recorded` (complete read) or `unknown` (failed or partial read), and a response recorded on a later date says so.
Per-set `side` is preserved when recorded (`left` or `right`), authored and provider text is Markdown-escaped and identity-redacted,
and only the trailing `ref:` occurrence id is kept.

### 10. Protocol testing

`TestingWorkflow` owns the assessment lifecycle and longitudinal history across two top-level tabs:

1. **Protocols tab:**
   `lookup` (bundled catalog grouped by Cycling / Strength / Field & power via `TestingCatalogPanel`) →
   `ready/lock` → `running` (delegates to `SessionRunner`) → raw trial / observation capture →
   `complete` or `abandoned`.

2. **History tab (`AssessmentHistory`):**
   Longitudinal physical-capital benchmark evidence and comparability tracking.
   - Groups cards by family (`Cycling`, `Strength`, `Field & power` via `getPerformanceTestFamily`).
   - Each card (`AssessmentSeriesCard`) presents the active comparison series: baseline value, latest value,
     longitudinal change (labelled `"raw change, no reliability estimate"` with status `insufficient_evidence` under D4),
     comparability, and validity.
   - Disparate protocol revisions or modified series-defining setup parameters establish separate comparison series;
     older or alternate series sit in an expandable disclosure with an explicit non-comparable marker
     (`not comparable: protocol revision changed` or `not comparable: setup/method changed` under D1).
   - Clicking "Details" on an attempt row opens the attempt detail modal (`AssessmentAttemptDetail`), showing attempt
     metadata, locked comparison context, canonical benchmark observations (including revision history and same-day
     body-mass-relative sprint W/kg or relative 1RM under D8), and the complete raw trials table with superseded
     trials clearly distinguished. A stored trial or benchmark revision that cannot be read is skipped and counted
     in a notice instead of failing the whole modal; an older revision never stands in for an unreadable head, so
     that benchmark is left out (#1202). Capture, correction and the diagnostic export still fail closed.
   - The toolbar provides one-click normalized CSV export (`assessment-history.csv`, 24 canonical columns) and
     offline diagnostic evidence export (`assessment_diagnostic_export_v2`).
   - The athlete can explicitly choose **Review block evidence** to list eligible block/evaluation
     pairs, then load one pinned review. The review binds to the exact validated intent revision and
     evaluation ID/revision/content hash; it does not silently follow newer heads. It presents the
     deterministic OV report with existing CSV/JSON exports and visible source limitations. A
     partial or unsupported source set is reported as insufficient evidence. This is a focused
     review action; the optional OV6.2 analytics dashboard remains deferred until repeated use
     establishes a need.

Open attempts are recovered on mount. The workflow records assessment-specific context and
raw observations around the shared structured-session execution. Global resume state marks
an in-progress testing execution with `SessionIntent = testing`, routing Resume back to the
`testing` screen.

For multi-trial assessment protocols (e.g. 1RM strength, vertical/horizontal jumps, medicine ball throw,
cycling sprint), capture provides a protocol-bounded raw trial table (`TrialCaptureTable`) with dynamic
attempts, validity options, local draft retention (`localStorage`, cleared on save, abandonment and
sign-out), live canonical reduction preview
(`CanonicalResultPreview`), and raw video reminder callouts. On an open squat/bench attempt the capture
screen additionally offers WL Analysis per-frame CSV import (`WlAnalysisImportPanel`): one exported file
per filmed attempt fills the load/velocity trial rows after a per-file preview (attempt number, load,
reps, chosen rep, velocities, completeness, proposed validity, warnings). Because the source weight cell
has no unit and ascent completeness cannot establish technical validity by itself, imported rows cannot be
saved until the athlete explicitly confirms kilograms, success/miss when suggested, and technical validity.
The import itself writes nothing; duplicate content digests are rejected even within one selected batch.
Imported rows remain in the existing UID-scoped local draft across reload when browser storage is available.
Unused planned rows are omitted from preview and save, including jump rows containing only
carried-forward standing reach after draft recovery. Measured values, notes, validity changes and import provenance
keep a row in validation. Equipment setup identities must be declared by the athlete rather
than supplied by generic catalog defaults, so different testing stations remain separate series.
The final immutable assessment save uses transaction-backed services and therefore requires connectivity;
an offline final-save failure leaves the local draft intact for retry instead of claiming a commit.
The sibling `OpenBarImportPanel` accepts local analysis JSON on the same screen. Its preview starts with
an empty kg load and disables Apply until the athlete enters a value in the protocol bounds. That entry
confirms kilograms; success/miss and technical validity still require confirmation. Reps interrupted by
tracking gaps or truncated at the clip edges are shown as excluded. Duplicate file or source-video hashes
block a second analysis of the same video in one attempt. File-name ordering fills free rows and keeps
saved/populated rows intact. Clearing a preview returns focus to its file chooser; files are never uploaded.

Importable-recording checklist (one video per attempt, `attempt N` tags, per-frame export with velocity +
displacement, kilograms, fixed side-on tripod, raw files kept outside the app) lives in the #897 plan's
WP5.5 section. The completion screen renders canonical
benchmark results alongside an interactive trial correction panel (`TrialCorrectionPanel`) for append-only
trial supersession. Trials already persisted by an interrupted save reload read-only, so a resubmission
cannot diverge from immutable stored evidence. For the bundled #897 physical-capital trial-capture flow,
scoped diagnostic JSON export (`assessmentExportService`) downloads the supported physical-capital
protocol revisions, attempts, raw trials and canonical revision history for offline audit/coaching handoff.
It omits the Firebase UID but remains personal health data (values, notes, device identifiers).

Because `testing` and ordinary `sessions` share the runner, their in-run visual structure is
very similar; provenance/context around the runner is therefore important.

### 11. Coaching and the automatic shift

Decision: [ADR-0055](../adr/0055-athlete-granted-coach-access.md). Services: `app/src/coaching/`,
`app/src/planShift/`.

**Coach.** `CoachHome` lists accepted athletes and waiting invites. Opening an athlete mounts
`AthleteWorkspace`, keyed by athlete, under a permanent "Coaching: {name}" bar with **Setup**, **Plan**
and **Training**. The selected athlete is component state and never part of the address. `useAuth().userId`
stays the signed-in coach: `Home`, `PlanView`, `Preferences` and `SessionRunner` are never mounted for an
athlete, because they write on load. When a read or write is denied, the workspace reads the grant again and
clears itself if access has ended.

**Plan editing.** `AthletePlan` opens the plan from the dates currently shown. `PlanEditor` holds the draft in
memory and publishes a new immutable revision, effective today or, when the athlete has already started
something today, tomorrow. Publishing is refused when the plan changed since it was opened. While a newer
version or a first plan has not started yet, **Edit next plan** opens that one and keeps its start date.
A draft with a session the athlete moved ahead of the start begins whole weeks earlier, with the
same absolute dates ([ADR-0056](../adr/0056-athlete-session-moves-and-day-order.md)).

**Athlete.** `PlanNotice` is the single line on Home for coach changes, moved sessions (**I did it**), the
"Did you do…?" question and a paused plan. `CoachAccessSection` in Preferences lists who has access and what
they changed, and removes access.

**Automatic shift.** Runs in the athlete's app before Home displays the plan, once per day, in ledger mode, online
and not during a session. Home opens with the stored dates after 5 seconds, and reloads if the shift finishes
later. A session start and a shift exclude each other in their transactions. If the shift saved first, or a newer version
of the plan now covers that day, the start is refused and Home says "Your plan just changed". Sessions on days that a newer
version covers are never moved.

**Stored data that cannot be read.** It is never ignored silently. The account owner, not a coach, gets a confirmed way out:
**Remove unreadable plan** on Plan, **Reset unreadable settings** in Training Setup and **Reset unreadable values** in Coach Preferences (readable parts are
kept), and **Delete unreadable goal** in Goals. `CoachAccessSection` sits outside the preferences form, so **Remove access** works even
when the form cannot be shown.

## Save/write ownership by flow

This table is intentionally high-level. It exists to prevent UX work from accidentally
moving an input across an authority boundary.

| Surface | Main write behaviour |
|---|---|
| Auth | Firebase auth plus auth-service flows; user defaults initialize in background |
| Onboarding | Ordered settings → intent profile → goal writes, then browser dismissal flag |
| Check-in | Daily subjective/safety/availability document plus follow-up responses |
| Home | Recommendation persistence and bounded interaction/claim writes |
| Goals | Explicit goal/event CRUD |
| Training Setup | Hard setup/constraint writes, including immediate-persist controls |
| Coach Preferences | Preference/connection/planning-intent edits with explicit save/reset where applicable |
| Data | Mostly read/export; Activities includes explicit corrective writes |
| Plan | Imported-plan creation/revision; athlete moves, day order and missed-session replacement in the placement overlay |
| My athletes | Writes to the athlete's goals, setup, maxes, schedule and plan, each with a `coach_changes` record in the same commit |
| Automatic shift | The athlete's placement overlay, its history and `placement_meta`, from the athlete's own app |
| Sessions | Template lifecycle plus `SessionExecution`/performed evidence |
| Testing | Assessment-attempt lifecycle plus raw observation revisions |

## Known confusing spots (observed, not proposed)

1. Desktop promotes Sessions, Testing, Goals, and Data; mobile promotes Plan and moves those
   items into More. Navigation muscle memory does not transfer cleanly.
2. `preferences` (soft), `constraints` / Training Setup (hard), and per-day check-in
   availability use different names and save models for partially overlapping concepts.
3. Tissue/safety information appears in daily check-in, persistent injury constraints, and
   post-session response/follow-up flows. The layering is intentional but difficult to
   discover.
4. Imported coach guidance and the same-day adaptive recommendation that seeds the
   tomorrow-forward forecast show a single follow-Home banner only on genuine today
   disagreement (`PlanAuthorityBanner` / `shouldShowAuthorityBanner`); agreement,
   unplanned coach days, and insufficient comparison data carry no verdict copy.
5. AI/context export has one canonical surface: the `brief` route. The DataView
   Context brief tab and Activities AI-export action route to it rather than duplicating it;
   when already inside the canonical `brief` screen, that action returns to Context brief.

6. `sessions` and `testing` share `SessionRunner`, so the execution UI alone does not strongly
   communicate provenance.
7. Every audited terminal state now carries a forward action (#493): DataView's no-data
   state offers Retry (recompose via `App` `loadDecisionInput`) and Back to Home; PlanView
   invalid/unavailable states offer repair navigation, forced resync, corrected-plan import,
   and Retry; a missing stored session prescription stays fail-closed but offers Back to Home
   with explicit reopen guidance; testing abandonment names the loss and offers a fresh
   attempt or Done (abandonment itself stays terminal for that attempt); and a storage-blocked
   Skip keeps the wizard open with guidance plus an explicit Continue-for-session choice
   instead of counting a failed persistence attempt as a completed skip.
8. Garmin is used both as an app sign-in path and as a wearable/provider connection, which
   can read as one task even though the flows and credentials have different purposes.

## Recommendations for future flow improvements

These are candidates, not committed architecture. Keep behavioural fixes separate from this
living-reference section when implementing them.

### Information architecture and naming

1. ~~Use one user-facing name per `Screen` across Header, MobileNav, and screen titles.~~
   Done (#485): one canonical label per `Screen` renders from `navigation.ts`
   `SCREEN_LABELS` in Header, MobileNav, and each screen heading.
2. ~~Make desktop and mobile primary destinations more symmetrical, or document a deliberate~~
   ~~reason for the difference. A daily-loop set such as Today / Check-in / Plan is the most~~
   ~~obvious candidate.~~
   Done (#486): the navigation reference now records the deliberate desktop/mobile
   prominence difference and the exact active-state rules. Mobile keeps Plan as a primary
   bottom destination while desktop promotes Sessions, Testing, Goals, and Data; the More
   drawer groups the remaining mobile navigation by intent instead of pretending the two
   shells are fully symmetrical.
3. ~~Group Mobile More by intent (train / configure / understand) rather than one flat list.~~
   Done (#486): Train, Configure, and Understand are labelled drawer groups with short
   descriptions and per-destination visible/current state.
   Done (#482): the same three groups are now the shared cross-shell overflow model —
   `navigationGroups.ts` `DRAWER_GROUPS` renders in the mobile drawer and the desktop `Header`
    More menu, so both shells demote the same destinations under the same titles.

### Daily loop and repair

4. ~~Add an explicit authority/explanation banner when coach plan, adaptive forecast, and the
   Home recommendation differ~~
   Done (#487): `PlanView` renders `PlanAuthorityBanner` — a one-line follow-Home verdict
   that compares explicit coach guidance for today (session or rest) with the same-day
   adaptive recommendation that seeds the tomorrow-forward forecast. It is hidden for
   agreement, unplanned coach days, or insufficient comparison data, and it never overrules
   safety envelopes.
5. ~~Standardize fail-closed recovery: say what is missing, link to the owning repair surface,~~
   ~~and provide retry when retry is meaningful.~~
   Done (#483): every Home and PlanView blocking state names the missing input, links to
   the owning repair surface where one exists (goals, preferences, training setup, Garmin
   resync, plan import), and always offers retry or resync with no silent dead ends.
6. ~~Make Check-in progress and partial-save semantics explicit so Back/Skip versus submit is
   unambiguous.~~ Done (#488): `DailyCheckin` renders a 4-step `CheckinStepper`
   (Follow-ups, Recovery, Safety, Availability). Recovery/Safety/Availability status is
   derived read-only from the last successfully persisted daily document, while Follow-ups
   reflects the outstanding review queue, so unsaved defaults or edits never masquerade as
   saved progress and Skip/Back remains intentional.

### Settings

7. ~~Visually pair Training Setup (hard gates) and Coach Preferences (soft preferences), with
   cross-links between overlapping equipment/time/environment concepts.~~
   Done (#489): each overlapping control names its counterpart inline from either side, and
   both headers state their save semantics (immediate autosave on Training Setup, explicit
   Save on Coach Preferences). Engine authority unchanged. Full tab-merge deferred.
8. ~~Either remove `Goals.onNavigate` or use it for explicit repair/deep-link flows; an unused
   navigation prop is misleading API surface.~~
   Done (#484): removed the unused `Goals` `onNavigate` prop — no repair flow needed it —
   and kept `constraints` as the stable route key with user-facing copy in `navigation.ts`
   `SCREEN_LABELS` (`Training Setup`).
9. ~~Review immediate-persist Training Setup controls for undo/confirmation where a mistaken
   toggle can materially change feasibility/safety decisions.~~
   Done (#492): destructive autosaved controls (equipment, safety limits, injury-constraint
   add/edit/remove) offer a one-shot Undo toast that reverts to the pre-save snapshot via
   `trainingSettingsService` `buildRevertUpdate`; non-destructive edits keep instant-save
   with no toast. Gating semantics unchanged.

### Sessions and testing

10. ~~Differentiate normal session execution and protocol testing more strongly around the
    shared runner, especially during execution and completion.~~ Done (#496):
    `SessionRunner` takes a chrome-only `mode` (`session` | `assessment`, default
    `session`): assessment mode tints the runner header with a `Locked assessment` badge,
    `TestingWorkflow` keeps the protocol lock visible (collapsed) above the shared runner
    during execution with the attempt id and abandon cost, and `SessionCompletionSheet`
    identifies the saved `SessionExecution` plus its linked `AssessmentAttempt` context. The
    `AssessmentAttempt` itself is completed only after raw observations are saved. No
    execution or observation persistence semantics changed.
11. ~~Consolidate the structured-session creation entry points behind a clearer `New session`
    chooser while preserving the underlying import/manual/template contracts.~~ Done (#495):
    one `New session` entry with a From template / From fixture / Import JSON / Build manually
    chooser; save-as-template is a secondary action inside the completion dialog rather than
    an active-run peer action.
12. ~~Make companion/follow-up executions explicit and clarify whether abandoning a testing
    attempt is intentionally destructive/terminal before confirmation.~~ Done (#494):
    the `SessionRunner` companion prompt labels companions as follow-ups to the finished
    session — explicitly not the next workout block — via `resolveCompanionPromptCopy`,
    and the `TestingWorkflow` abandoned stage states what was lost (the locked attempt
    will never produce a benchmark observation, and abandonment is terminal) with a
    `Start a fresh attempt` forward path back to the protocol lock. No execution or
    persistence semantics changed.

### Onboarding, auth, and export

13. ~~Add an explicit onboarding Skip/dismiss path only if product semantics define what a
    goal-less dismissed account should do; do not implement it as a browser flag alone.~~
    Done (#490): Skip persists only the per-user dismissal key — no goal, no training-settings
    writes — skipped completions are logged to local usability telemetry (including skip
    stage), and a goal-less dismissed account can re-launch the wizard from Coach Preferences.
14. ~~Use distinct copy for app authentication (`Continue/Sign in with Garmin`) and wearable
    data connection (`Connect Garmin wearable`).~~ Done (#497): `LoginScreen` garmin mode
    uses `Sign in with Garmin`, `GarminConnectionSection` uses `Connect Garmin wearable`.
15. ~~Choose a canonical AI-export surface and make the other export affordances clearly point
    to or distinguish themselves from it.~~
    Done (#491): `brief` is the canonical Export-for-AI surface; the DataView Context-brief
    tab and Activities AI-export action route to it (or return to the local Context brief tab
    when already on the canonical screen). The legacy raw Activities clipboard exporter is
    removed from the UI. Exported brief content is unchanged (daily 2d vs full 14d windows,
    char and token counts).
16. ~~Add local retry/repair affordances to weak recovery states, starting with DataView's
    null-input state and PlanView source failures.~~
    Done (#493): audited every terminal state from the issue against the merged tree.
    Already covered, kept as-is: PlanView INVALID/UNAVAILABLE repair navigation, forced
    resync, and corrected-plan import (`PlanView` `forecastRepairTargets`,
    `planImportRepairOffered`); testing-abandonment fresh-attempt path (`TestingWorkflow`
    `startFreshAttempt`, `describeAbandonedAssessment`, `canStartFreshAssessmentAttempt`);
    onboarding Skip with relaunch (#490); the check-in stepper (#488); and the Home/PlanView
    repair triplet (#483). Fixed by the audit itself: DataView null-input Retry plus Back to
    Home (`DataView` `onRetry` wired to `App` `loadDecisionInput`); a Back to Home action plus
    reopen guidance on the fail-closed SessionRunner prescription-missing state; and
    storage-blocked Skip guidance with explicit Continue-for-session
    (`OnboardingWizard` `blockedSkipStage`, `skipOnboardingForNow`,
    `continueOnboardingSkipForSessionOnly`). A failed storage attempt no longer fires
    completion telemetry or `onCompleted`; the event is recorded only after durable or
    explicit session-only dismissal. No decision-engine, Firestore, or schema semantics
    changed.

### Structured ledger export (#1145)

The canonical Context Brief screen offers **Export ledger (JSON)** beside its existing
clipboard/Markdown/JSON actions. It reads existing account-scoped records only after a click,
uses the selected date and purpose, disables the action while assembling, and offers retry
feedback on a failed download. Changing account/date/preset discards an in-flight result.
In ledger mode the Markdown copy and download are the compact ledger update; the full JSON stays
this action. See the
[ledger export contract](./ledger-export-contract.md) for source completeness and bounds.

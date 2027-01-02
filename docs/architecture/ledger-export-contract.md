# Structured ledger export contract (D-EXPORT v1)

The canonical structured ledger export is `ledger-export-v1`, defined by
`app/src/ledger/export/schema.ts` and `ledgerExport.schema.json`. Its approved design and
owner decisions are in [the #1145 plan](../plans/2026-10-25-issue-1145-ledger-export-v1.md);
[D-EVAL criteria](../analysis/2026-10-25-adr-0052-d-eval-criteria.md) merged alongside that
design. This reference describes the shipped exporter, including the Phase 2 compact Markdown renderer.

## Entry points and authority

On the canonical Context Brief screen, **Export ledger (JSON)** lazily calls
`services/ledgerExportService.ts` `LedgerExportService.build` for the authenticated account,
selected Warsaw date and purpose. The filename is
`ledger_<purpose>_<startDate>_to_<endDate>.json`. Exporting is read-only and never reconciles
occurrences, migrates settings, uploads data, or evaluates engine recommendations. Pending
downloads are discarded when their account/date/preset component unmounts. Failure leaves a
retryable status beside the action. A source failure is represented in the file itself.

`buildLedgerExport` accepts already-read records and an injected `exportedAt` without IO.
`renderLedgerExport` is a deterministic Markdown view of that same `LedgerExport`; it
renders all five layers, provenance, units, missingness, semantic dates, context-history
gaps, and omission counts. It escapes embedded text so values cannot inject Markdown rows
or headings. The ledger module boundary test forbids direct or transitive engine imports.

In ledger mode (the default since #1254) the same screen's Copy, Download Markdown and
Download JSON actions use the ledger as well: `ContextBriefService.build` renders
`renderLedgerExportCompact` (below) instead of the legacy brief text, and the Markdown copy and
download carry that compact text. **Download JSON** and **Export ledger (JSON)** stay the full,
canonical `ledger-export-v1` document. Engine mode (the default-off `engineRecommendationsEnabled`
rollback) still produces the legacy brief under the [Context Brief contract](./context-brief-contract.md),
including its engine opinions. The additive ledger JSON has a separate schema version; it is not
`context_brief_export_v2` and does not embed the Markdown. No brief-contract or policy-version
bump is required.

## Compact Markdown renderer

`ledger/export/compact/renderLedgerExportCompact.ts` is a pure Markdown view of the same
`LedgerExport`, sized for pasting into one long-lived AI chat. Every
leaf that is missing, stale or unavailable stays visible, grouped into one `missing:` line per item
rather than printed as zero or false; names sharing a state are listed once before it
(`missing: stepNotes, fallback (not_recorded); statusHistory (not_yet_supported)`). Some recorded detail is summarised, with the full record in the
JSON: a placement's status history is a count and the latest change date, a performed occurrence's
set counts are one `<work>/<planned> work sets (+<warmup> warm-up)` phrase, a consumed placement or link row is printed once
(under Today, Yesterday or Upcoming; its collection then prints `<name>: <n> shown above`). A
user-context collection whose items are all abbreviated prints `<name>: <n> unchanged (listed above)`
instead, since those items are only named on the `unchanged since` line. An
inactive or unavailable flag is a summary line (and non-active flags sharing state, date range,
`definitionVersion` and `sessionRef` share one comma-joined line via `inactiveFlagLines`); an active
flag prints in full, with its `definitionVersion` and `evaluatedAt` (omitting the date prefix when on
`observedOn` via `formatEvaluatedAt`) when persisted, and `recovery_beyond_baseline` folds each
`(metric, metric_delta7d, metric_band)` triplet onto a `triggers:` line (`activeFlagInputLines`).
Numeric leaves shorten decimals via `formatNumber`, long SHA-256 hex hashes shorten via
`formatValue`, `sleepDurationSec` formats in hours, uniform measured `recovery` rows fold onto one
date line (`recoveryFactsLines` / `asCompactRecoveryRow`), empty measured collections group onto
`no rows (measured): <names>` (`isEmptyMeasuredCollection`), `not_yet_supported` derived slots group
onto `not_yet_supported: <ids>`, and uniform measured user-context entries (`equipment`,
`guardrails`, `environment`, `preferences`, consecutive-date `schedule_window` runs in `availability`,
active `constraints` with measured `equipment` fields superseding legacy toggles, and active `goals`
deduplicating matching `goal-<id>` `events`) fold into compact summaries. Placement headers and the
planned part of a yesterday line carry the record ids (`plan-1@2:s4`, `plan-1@2:s1 → occ-1`).

Provenance (spec 2a): the header declares `states: measured unless noted; source shown per group`,
so `measured` is never printed per field. Source is provenance, not a state: each record group line
carries `(<collection>; <field source>)` once, for example `### recovery (daily_recovery_snapshots; garmin)`
(a singleton prints just `(<field source>)`; the group source is the most common field source). A field prints its
source only as an exception, `(source X)`, or `(X, stale, <observed date>)` alongside a non-measured
state; semantic dates (`D-1` steps, stale observation dates) and units stay on the line. A
non-measured collection state prints as `state: <state>` under the group line, and an unreadable empty
collection is one line ending in its collection name.

Source and omission handling: `## Sources` abbreviates successful sources (`sources: all measured`
or only the non-measured ones, each with `newestObservedOn` and `reason`). Every omission count
(`droppedUndated`, `<name> outside window`) and the activities truncation warning
(`truncated: <bool>; totalInWindow: <n>; exported: <n>`, also on an empty activities collection)
stay on the collection's own line.

Flag ranges: inactive/unavailable evaluations of one id collapse only when calendar-consecutive
and identical in label (`inactive`, `unknown (<state>)`, `inactive (<state>)`), `definitionVersion`
and `sessionRef`; a version or session change breaks the range and each line names its
`(definition <v>; session <ref>)`. Two evaluations of the same id on one date are never merged:
each prints on its own line with `evaluated <evaluatedAt>`. Unavailable dates never fold into inactive.

Size targets on the fixture morning export (asserted in `previousContext.test.ts`): at most 8,145
characters with a matching `previousContext`, 13,032 without. `renderLedgerExport` remains the verbose diagnostic view.
Output starts with `# Ledger update — <asOfDate> (<purpose>)`, then:

1. `## Today (<date>)` (`todaySections.ts` `renderTodaySections`): today's check-in and recovery
   values inline with their 7-day/recent average, 28-day/long baseline, spread (`28d` stdev/MAD or
   subjective variability), and the exported `<field>_delta28d` leaves (`baselineLines.ts`
   `baselinedRecordLines`, `RECOVERY_BASELINE_TRIPLETS`, `CHECKIN_BASELINE_TRIPLETS`; a missing
   baseline prints its state; a delta that is not measured prints `delta: <state>`; the renderer
   never subtracts), today's evaluated flags, and today's planned sessions or rest day in full. `## Derived`
   (`derivedLines.ts` `derivedMetricLines`) suppresses redundant `biometric_baselines` /
   `subjective_baselines` triplets and deltas already printed inline under Today (`shown in Today
   above`), while keeping `recordedDays` and any missingness visible.
2. `## Yesterday (<date>)` (`yesterdaySection.ts`): one line per performed occurrence (`occurrenceLine`),
   with the validated `workSets`/`plannedSets`/`warmupSets` (an absent count prints its state, never 0),
   session RPE from the responses named in `linkedResponseIds`, the executed definition, and the
   planned session title joined through `plannedToPerformed`. When `workSets` is present, a
   `detail:` line points readers to the exported `exerciseSets` under Facts, and to History for rest
   times, which the export does not read. When the sets are not exported it points to the separate
   `completed_workout_v1` session report (`training-occurrence/completedWorkoutJsonExport.ts`
   `exportCompletedWorkoutToJson` and `training-occurrence/completedWorkoutMarkdown.ts`
   `formatCompletedWorkoutMarkdown`, copied from History **Copy for AI** or Home **Copy session for
   AI**). When `facts.performedTraining` has no rows for `D - 1`, it prints `performed: none
   recorded for <date> (<state>)` and falls back to summarizing any `facts.activities` rows observed
   on `D - 1` (`activitySummaryLine`), while full activity and segment details remain in `## Facts`.
3. `## Upcoming (<from>…<to>)`: planned sessions and rest days after the as-of date in date order
   (see [Planned schedule and strength detail](#planned-schedule-and-strength-detail)), then any
   other placement with its title, priority, status, summary, step notes and fallback. The section is omitted when the purpose
   has no forward window (diagnostic).
4. `## Sources` (non-measured only), `## Flags`, `## Facts`, `## Derived`, `## User context`
   and `## Coaching history`. Records already shown under Today, Yesterday or Upcoming are
   skipped by id so nothing prints twice. On `morning` exports, `planRevisions` keeps only the
   latest revision and revisions referenced by exported placements, links or overrides
   (`morningKeptRevisionIds`, noting omitted older revisions) and checkpoints unchanged revisions
   against `PreviousContext`; `planning` and `diagnostic` exports always print full `planRevisions`.

### Upcoming placements and the forward bound

Each placement in `coachingHistory.placements` carries the authored session content joined from
the verified plan revision by plan id, revision and session id: `title`, `priority`, `summary`,
`stepNotes` and `fallback`. A revision that is not exported makes those leaves `invalid` when the
`external_plan_revisions` source is invalid and `unavailable` otherwise; a session absent from a
readable revision, or a blank field, is `not_recorded`.

Placement rows are bounded by `window.startDate` through `window.endDate` plus
`PLACEMENT_FORWARD_DAYS` (`window.ts`): `morning` 7 days, `planning` 14, `diagnostic` 0. Past-facts
windows and the `overrides` bounds are unchanged. Dated placements outside that range are counted in
the additive `droppedOutOfWindow` field of the placements `LedgerCollection`, in the
same way `droppedUndated` counts undated rows; the compact renderer prints it as
`placements outside window: <n>`. Placement events stay cut off at `asOfDate`: a status change
recorded after the export date is neither applied nor listed in `statusHistory`, even for a
future placement.

The same extended bound decides which revision headers `planRevisions` keeps, so a future
placement on an older revision exports both its content and that revision's header. The service
reads such a revision even when it is referenced only by a placement: besides the header, the
activation history and performed links, it reads the plan's legacy (unscoped) placement overlay
and adds its revision when an assignment falls inside the placement bounds. That revision is
hash-verified like any other; when an older revision placed only through that legacy overlay has no
activation hash (`unverifiedPlanRevisions`), only that revision's placement content becomes
`unavailable` and its past `outcome` becomes `unknown`, leaving `external_plan_revisions`
`measured` and exporting no header for it. An unreadable legacy overlay degrades the placement
source.

### Abbreviating unchanged user context

`compact/contextCheckpoint.ts` `userContextCheckpoint` describes one export's user context (plus
`coachingHistory.planRevisions`) as a checkpoint: `formatVersion` (`CHECKPOINT_FORMAT_VERSION`),
`itemHashes`, `selectionDates` and, per tracked collection or single record name,
`collections[name] = { scope, complete, from? }`. It stores only hashes and comparison metadata,
never context text.

- **Hashes.** `userContextItemHashes` hashes each item (key `<collection>/<id>`, `<name>` for single
  records and `trainingDislikes`) with a stable 32-bit FNV-1a over its sorted-key JSON: the leaves
  with their state and source, `since`, `revisions` and the record's `observedOn` (`planRevisions/<id>`
  hashes `{ observedOn, fields }`, limited on `morning` exports to `morningKeptRevisionIds`).
  `observedOn` is the item's own semantic date (an availability or travel date, a goal's target date),
  not an export artifact, so it is hashed. Only `readAt` and `exportedAt` are excluded, wherever they
  appear. Residual risk: a 32-bit hash collides with probability about 2⁻³² per changed item, in
  which case a changed item would read as unchanged. The hash is for change detection, not security.
- **Scope.** Mirrors `buildUserContext`: `from:<window start>` for `travel`, `venueRestrictions`,
  `availability` and `events`; `active+resolved-from:<window start>` for `injuries`; `all-active`
  for `goals` and `constraints`; `current` for the single records and `trainingDislikes`; and
  `morning-active` (for `morning` exports) or `all` (otherwise) for `planRevisions`. The
  date-windowed collections also store their lower bound, `from` (the window start).
- **Selection dates.** `selectionDates[key]` is the date the collection's bound compares against in
  `buildUserContext`: `travel` and `events` by end date (an intent block's `dateRange.endDate`; a goal
  event's end date is its `targetDate`), `availability` and `venueRestrictions` by `date`, a resolved
  injury by `resolvedAt`. An active injury, goals, constraints, single records and `planRevisions`
  have none: they are not selected by date.
- **Complete.** A collection is complete only when its state is `measured`, `droppedUndated` is 0 and
  it is not truncated. A single record is complete when its settings source (`training_settings` or
  `preferences`) was read `measured`. `trainingDislikes` has no source to read: `measured` or
  `not_yet_supported` (a schema-fixed state) counts as complete.
- **Version.** `CHECKPOINT_FORMAT_VERSION` (currently `4`) is bumped whenever the hash contract or
  these rules change. Version 1 added `observedOn` to the hash and the metadata; version 2 added
  `selectionDates` and `from`, which decide removal on a moved window; version 3 added
  `coachingHistory.planRevisions` to the checkpoint (`userContextSection` filters out `planRevisions`
  keys and `coachingHistorySection` applies them only on `morning` exports, where kept revisions
  were rendered under `morning-active`); version 4 uses stable stored or content-derived injury ids
  instead of positional indices. Both the renderer and the store reader treat another or no
  `formatVersion` (a legacy stored value) as no checkpoint: full context.

**Refresh export (Phase 4).** The `planning` purpose is the export used to start a new chat, so
`renderLedgerExportCompact` ignores any `PreviousContext` for it (`purposeAlwaysRendersFullContext`) and
its header carries a `use: refresh export for starting a new chat` line. Its placements already reach
`asOfDate + 14` (`PLACEMENT_FORWARD_DAYS`). The Data view labels the preset **Block Planning · new chat**
and shows **Include full context** fixed on for it. No schema change.

Given a `PreviousContext` (a checkpoint plus `exportedOn`, which is the confirmed export's
`asOfDate`, so `unchanged since` names that as-of date), the renderer collapses items whose key and
hash both match into `unchanged since <exportedOn>: <n> items (<keys>)`, except items of a collection
whose read failed (`unavailable`), which are never abbreviated. Changed and new items print in full.
A key that disappeared prints:

- `removed: <key>` only when the current read of its collection is complete, the checkpoint's entry
  for that collection is complete, and the key is still within the current selection: the same
  scope, or, for a date-windowed collection whose window moved, a stored selection date on or after
  the new `from` (or no selection date, as for an active injury);
- `not readable now: <key> (<state>)` when the current read is incomplete (`incomplete` when the state
  is `measured` but rows were omitted or truncated);
- `out of scope now: <key>` when the read is complete but the key left the selection: either a
  date-windowed key's selection date fell before the new window start (as when the morning window
  moves forward a day past it), or, on `morning` exports, a `planRevisions/<id>` entry still present
  in `coachingHistory.planRevisions.items` rotated out of `morningKeptRevisionIds`
  (`morningOmittedRevisionKeys` in `compact/contextCheckpoint.ts`).

The renderer takes the checkpoint as an explicit input and reads no store or clock.

`mergeCheckpoint` builds the checkpoint stored on confirmation. A complete read replaces its
collection's hashes, selection dates and metadata. An incomplete read keeps the prior checkpoint's
metadata and the prior entries of items absent now, and overwrites the entries of items present now
with their current hash and date (they were printed in full, so the chat holds that version); with no
prior it stores nothing for the collection. An unreadable item is therefore never later abbreviated
as unchanged. A complete read in a moved window advances the checkpoint to it: out-of-scope keys are
reported once as `out of scope now` and not carried, since carrying them would accumulate stale keys;
an item that reappears prints in full. This implements the Phase 2c checkpoint rules in
`contextCheckpoint.ts` and `previousContext.ts`; the incomplete-read rule was confirmed by the owner on 2026-11-22.

The brief screen (`DataView`, `components/useBriefCheckpoint.ts`) advances nothing on copy or
download. In ledger mode `ContextBriefService.build` returns the export's `contextCheckpoint` and
`exportedAt`. A successful Markdown copy or download captures a snapshot in memory: the user id, chat,
purpose, `asOfDate`, `exportedAt` and the checkpoint, never recomputed. **Added to this chat** then
stores it in `localStorage` under
`adaptive-training:context-brief:previous-context:<uid>:<encodeURIComponent(chat)>:<purpose>` for the
captured user, chat and purpose only (`components/briefPreviousContext.ts` `confirmSnapshot`).

- **Binding.** If the account or the chat changes before confirmation, the pending snapshot is
  dropped (`pendingSnapshot`) and the button is disabled; the screen then reads only the new
  user's or chat's key.
- **Ordering.** The stored value carries `exportedAt`. `confirmSnapshot` re-reads the key right before
  writing and refuses a snapshot older than the stored one, so a late click or another tab never
  overwrites a newer checkpoint. The `role="status"` line then reads "A newer checkpoint is already
  saved for this chat." A failed write reads "Could not save the checkpoint on this device." and may
  be retried.
- **Disabled states.** The button is disabled again whenever a new brief is built and until the next
  export, and while no chat is named. `components/briefCheckpointHint.ts` maps the reason to a hint:
  no chat → "Name the chat to save a checkpoint."; engine mode (no checkpoint) → "Checkpoints are
  available in ledger mode."; brief rebuilding → "Wait for the brief to finish updating."; pending
  snapshot dropped by an account or chat switch → "Copy again for this chat."; nothing exported yet →
  "Copy or download the Markdown first."

The **Chat** input is a local label (max 40 characters, trimmed, remembered per user under
`adaptive-training:context-brief:chat:<uid>`); it and the user id are never part of an export. An
empty chat, another chat, another user, an unreadable, malformed or legacy store all yield a full
export, and the old purpose-only keys are no longer read and are removed on load. The **Include full
context** checkbox ignores the stored checkpoint for that view.
Copy and Download Markdown are disabled while the brief on screen is not the one the current chat and
toggle describe, so a copy can never carry the wrong variant.

## Planned schedule and strength detail

These are additive inside `ledger-export-v1`; `placements`, their outcomes and the other existing
fields keep their meaning.

**`coachingHistory.plannedSessions`** (source key `external_plan_schedule`). Stored placement
overlays record only departures, so the service (`services/ledgerPlannedSchedule.ts`
`readPlannedSchedule`) resolves `asOfDate` through `asOfDate + PLACEMENT_FORWARD_DAYS` with
`activeExternalPlanService.getGovernedPlanDays` (invalid headers fail, an invalid overlay
degrades), using that range's fixed activities. Each date comes from the plan that governs it.
One row per placed session of any status (id `<planId>@<revision>:<sessionId>`) and one per
authored rest day (`<planId>@<revision>/rest/<date>`, which no session id can match, session-only fields `not_applicable`).
`changedByAthlete` is true only when a stored assignment exists for the session and is not
`superseded` (an import writes those), and `invalid` when the overlay is unreadable. It is false for a session
whose date was set by a coach or the automatic shift, as listed in `placement_meta/current` `setBy`
([ADR-0055](../adr/0055-athlete-granted-coach-access.md)). Plans without that metadata export exactly as before; if it
cannot be read, changed sessions report `invalid`. `prescription` is one plain-text line per exercise step (other steps appear only when they carry a
note or stop condition), dosed by
the session report's formatter (`completedWorkoutMarkdown.ts` `plannedDoseText`).

The collection is `measured` with no rows when no plan covers the range. An unreadable plan gives
no rows and `unavailable` or `invalid`. An unreadable overlay keeps the rows and reports
`invalid`; a failed fixed-activity read keeps them and degrades the state. The resolver knows only
current placements, so an export whose `exportedAt` falls after `asOfDate` (Warsaw) is not
resolved: `unavailable`, reason `as_of_date_in_past`.

**`facts.performedTraining[].exerciseSets`** is the session report's exercise blocks as plain
lines (`plainExerciseLines`): heading with the planned dose, warm-up and work sets, swaps, added
and not-performed exercises. A work set with no recorded effort of any kind says `effort not recorded`. Rest events
are not read, so nothing is said about rest. When this device's diary save queue holds failed
writes or cannot be read, the block says the set log may be incomplete and exercises without sets
read `Unknown`, as in the session report. `performed as` appears only when the performed exercise
differs from the authored one. Headings also carry laterality, legacy `kind`/`target` effort,
checkoff rounds, the step a relative load refers to, and block rounds, which replace the step's own
sets as they do in the runner. Content that cannot be formatted gives
`null` with state `invalid` for that occurrence only (likewise a planned session's
`prescription`); unreadable, reversed or out-of-range rest, effort, tempo or load values are labelled `not readable`.
Stored sets that fail validation withhold detail and set counts for that occurrence only. Unreadable executions or definitions give `null` with
the same states as the set counts. `morning` exports are `not_applicable`; `planning` keeps the
newest 12 occurrences with at most 40 lines each and `diagnostic` 30 with 80
(`PURPOSE_BOUNDS`), by date then id. Cut lines are counted in a final `… N more lines omitted`
line; older occurrences are `not_applicable` and the compact view prints their count.

**`facts.strengthMaxes`** (source `preferences`) has one record per stored 1RM: `exerciseId`,
`valueKg`, `origin` (`manual`, `derived`, `coach`, `garmin`) and `recordedAt`. The strength profile
wins over the legacy top-level value. Values are not recomputed, windowed or counted as undated.
`morning` exports are `not_applicable`.

In the compact view, Today and Upcoming list the planned rows in date order, with the placement's
history line on the same block, and names an unavailable or invalid history as missing. A
placement row a measured schedule does not contain is printed under `placements outside the
schedule (the plan in force on that date does not include them)`. When the schedule is not
measured, a stored placement whose date differs from the planned row is printed too. "No session or rest day planned" is claimed only for a measured
schedule; otherwise the state and reason are printed. `morning` omits prescription lines after
`asOfDate`.

## Five layers

| Layer | Contents | Authority and gaps |
| --- | --- | --- |
| `facts` | Recovery, check-ins, canonical performed occurrences, session responses, current assessment observation heads, body mass, nutrition, bounded activity detail, competition outcomes | Recorded facts only; provider activity rows are provenance and never added to canonical totals |
| `derived` | Biometric and subjective baseline metrics with units, readiness and source states | D−1 step normalization and performed-load slots remain `not_yet_supported`; no engine derivations are called |
| `flags` | The closed four D-FLAGS ids with immutable evaluation metadata and inputs | Persisted versions pass through in deterministic date/session/time order; uncaptured dates remain `not_recorded`; under HA7 `visible-v1` ([ADR-0054](../adr/0054-ha7-visible-early-warning-release-gate.md), `#1263`), `illness_anomaly` passes through the revisions `flagCaptureService` captured via `evaluateIllnessAnomalyFlag` from the latest persisted health-anomaly assessment (revisions captured before the unlock keep `null / not_yet_supported` with reason `ha7_release_gate_unmet`; raw shadow payloads stay excluded) |
| `userContext` | Current active goals/constraints, settings/equipment, active injuries and resolved injury periods overlapping the window, preferences, travel, venue restrictions, availability and intent-block events | Injury `since` and `resolvedAt` use recorded dates; legacy onset stays unknown. Other unsupported effective dates and revision history stay explicit; `updatedAt` does not establish field-level history |
| `coachingHistory` | Immutable external-plan revision headers/rationale, as-of placements with a derived past `outcome`, immutable placement events, moved/dropped placement overrides plus in-session swaps/omissions (with the athlete's choice reason), canonical planned→performed links | Drop/move reasons on changes saved before Phase 3C, and unrecorded legacy history, remain `not_yet_supported` |

`legacyEngine` is null in the user-facing export. The pure builder supports an explicitly
supplied legacy layer; the production service never supplies it. No engine opinion belongs
in facts or derived metrics. Tests assert the forbidden opinion-key inventory.

Every leaf carries `value`, `source` and `state`; numeric observations also carry their
explicit unit. Missing values are state-bearing nulls, never invented zeroes or an implicit
"none". States are `measured`, `missing`, `unavailable`, `invalid`, `not_collected`,
`not_applicable`, `stale`, `not_recorded`, and `not_yet_supported`. A measured zero/false stays
measured. Collections carry source/state/items plus undated omission counts; activity detail
also carries truncation and total-in-window counts. Stale observations retain `observedOn`.

## Read paths and completeness

The assembly reuses existing user-scoped readers under `users/{uid}`; it does not issue a
second copy of the legacy brief build. In particular, settings use
`peekTrainingSettingsState`, schedule availability uses authoritative
`schedule_window_manifests` through `getWindowsForDateState` (the export's compatibility
source key remains `schedule_windows`), and performed occurrences use the canonical
repository. Each performed-training fact includes `executedDefinitions` for its linked executions,
with the `authored` or `reduced` choice recorded at an external-plan launch, and `unknown` when
no choice was recorded (older executions, and launches that offer no such choice). The value is
never inferred from the session source. Missing or unreadable linked executions leave the field unavailable.
Validated execution entries supply a bounded occurrence-level exercise/set
summary, excluding deleted entries and choice events. Missing entry evidence is not a zero
summary. A linked provider activity does not create a second performed row.

Phase 2b adds four additive performed-training fields. `plannedSets`, `workSets` and
`warmupSets` (unit `sets`) are separate state-bearing counts built by
`services/ledgerStructuredWork.ts`. `plannedSets` sums the block-aware target
(`targetEntriesForGroupStep`) of every exercise step of each linked execution's pinned
definition, resolved through `resolveSessionDefinition` from its `prescriptionHash` (or the
source's own definition). Step alternatives and rest/transition steps are never summed. Optional
steps count as prescribed, as in `comparePlannedVsPerformed`. A `reduced` execution with no
`prescriptionHash` has no pinned reduced definition, so `plannedSets` is `unavailable` rather than
the authored count. A missing, invalid or unreadable definition leaves `plannedSets`
`missing`/`invalid`/`unavailable`, never 0. One prescription is one denominator: an occurrence
linked to more than one structured execution (for example an abandoned run and a re-run) is
unresolved, as `canonicalBroadHistory.ts` treats multiple structured sources, so `plannedSets` is
`unavailable` while `workSets` and `warmupSets` still sum the real performed sets of every run, and
the compact line then prints no ratio (`9 work sets (+1 warm-up) (planned: unavailable)`).
`workSets` counts live, non-choice, non-warm-up entries via `performedSetCounts` and the runner's
`completedPrescribedSets` rule (for both per-side holds (`duration` entries with `side`) and per-side
carries (`distance` entries with `side`), each left/right pair for the same payload kind and
recorded exercise counts as one set once both sides are logged); `warmupSets` counts live entries flagged
`isWarmup`. A warm-up *block* is not a warm-up set: its exercise steps count toward
`plannedSets`, and sets logged on them without the flag count as work. Linked provider work is
never added. An
unreadable or missing linked execution leaves all three `unavailable`; an occurrence with no
structured execution reports them `not_applicable`. `linkedResponseIds` lists, ordered by date
then id, the session responses whose `sourceSession` is `{ kind: 'execution', id }` for one of the
occurrence's `structured_execution` refs. `SessionResponse.occurrenceId` is a planning identity
and is never used as this link. The field is `unavailable` when responses or the execution refs
could not be read and `not_applicable` without structured work.

Response reads use recorded response dates, including later-day/next-morning records.
Assessment loading reuses the brief's bounded goal/completed-attempt discovery and current
head validation, with at most twelve bindings and one hundred attempts per protocol. It
exports recorded observations, not benchmark verdicts. Competition outcomes use a validated,
ID-ordered scan of at most 200 records plus a truncation sentinel and filter by Warsaw date;
a scan limit reports `unavailable`, not completeness. Invalid bounded rows report `invalid`.

External-plan reads reuse the plan list, header, activation, immutable revision and current
placement and placement-history readers. Each exported revision is content-hash verified. Latest revision import
times come from the header; older activation records preserve the same import instant
written by the import transaction. Revisions referenced by performed work are read alongside
activation history. Authored links require the execution content hash and session id to
match that verified revision. A missing referenced execution makes linkage unavailable;
it never becomes measured absence. The link keeps the recorded execution session date,
not a date subsequently moved in the mutable overlay. The builder retains revisions referenced
by in-window placements or performed links plus the latest revision per plan, even when a
current placement has moved outside the window. Placements with recorded history are reconstructed as of the export date; their
`statusHistory` contains the dated before/after events and explicit successor links. Successor
links are written when a revision that declares `replacesSessionId` is imported: the replaced
session's placement in the previous revision becomes `superseded`, and its event names the
replacing revision and session (`docs/external-plan-schema.md`, #1172). An export
date before the first recorded event uses that event's previous snapshot, with `statusHistory`
left `not_yet_supported`.

**Placement outcome (Phase 3).** Each placement dated before `asOfDate` carries a derived,
export-only `outcome` from `derived/placements/placementOutcome.ts` `classifyPlacementOutcome`;
today and later are `not_applicable`. First match wins: a valid hash-verified planned-to-performed
link is `performed`; incomplete reads (placements, plan revisions, links, performed training or
plan executions), a removed placement, or a link or execution whose revision or content hash did
not verify (`unverifiedPlanEvidence`) is `unknown`; status `completed` or a completed execution
without a link is `done_unlinked`; a started or abandoned execution is `started_not_completed`;
status `dropped` or `superseded` keeps that status; anything else is `missed`. Executions are
matched by plan id, revision, session id and verified content hash (`planExecutions`), never by
title, and a moved session is judged on its as-of assigned date. Evidence is read only inside the
export window, so a placement is also `unknown` when the reads cannot cover it: it is dated after
the window end; any date the session sat on, including each date it was moved from (`movedFrom`, except a date it was moved off before that date arrived), is
before the window start; a move is not fully recorded (a moved snapshot without `movedFrom`, saved
before it was recorded, a moved row with no history, or truncated history), so the authored date
and any attempt on it are unknown; or the same plan session has a link or execution under another revision, or a newer
revision of the plan was imported on or before its date. Nothing is written back.

**In-session swaps and omissions (Phase 3B).** `coachingHistory.overrides` also carries one
`choice:<executionId>:<rootEntryId>:<actionIndex>` row per swap or omission the athlete chose
(`services/ledgerChoiceOverrides.ts` `choiceOverridesForExecution`). Only the effective event of each
choice's correction chain counts, so a correction is never a second override; the id uses the chain's
root entry, so a correction that only changes the reason keeps the same row. A superseded choice that
still governed live performed entries (`governingChoiceEntryId`) is also exported, as
`choice:<executionId>:<rootEntryId>@<entryId>:<actionIndex>` with `correctedLater: true`, because the
sets done under it were real. It is exported once per chain and option, with that option's latest
governing reason, and not at all when the effective choice is the same option (a reason-only
correction is one override). Every other choice row has `correctedLater: false`, and plan drop/move
rows `not_applicable`. Each choice is
resolved against the definition pinned for that run (one read per execution, shared with set
counts): `select_alternative` → `swapped` with `step` and `replacement`; `omit_step` → `omitted` with
`step`; `end_block` → `omitted` with `step: rest of block: <title>`; `end_session` → `omitted` with
`step: rest of session` (the runner applies all three by making the affected steps optional). Load,
set or rep reductions are not overrides. A choice the
pinned definition cannot resolve keeps `kind: null` with the reason as its state (`invalid`, or the
definition read's state). `reason` is the athlete's choice reason, `not_recorded` when blank. Plan
drop/move rows carry `step`/`replacement`/`executionState`/`correctedLater` as `not_applicable`; their `reason` is
`{ code, note? }` as recorded on the assignment as of the export date (from the immutable placement
event, never a later overlay value), `not_recorded` when the athlete was asked and left it blank,
and `not_yet_supported` for a change written before reasons were asked (Phase 3C). Each choice row carries the
run's `executionState`, so an abandoned run or a rerun is not mistaken for the completed one. The
collection's `source` names both reads (`external_plan_placements + performed_training_occurrences`)
and its state is the worse of the two.

A save over a corrupt current overlay, or a corrupt legacy fallback, still writes the new overlay.
Its event records `previous: []` with `previousState: 'invalid'` and a `previousStateReason`
code (`current-schema-invalid`, `current-identity-mismatch`, `legacy-schema-invalid` or
`legacy-identity-mismatch`). It never fabricates previous assignments, and it retains no
successor from the corrupt overlay. An overlay that claims another owner is never overwritten.
Each `statusHistory` entry carries `previousState` (`recorded` or `invalid`) and
`previousStateReason`. An invalid-prior event appears in the history of every placement of
that revision, with a null `previous`. It never reads as "no assignment before". Sessions in
the last recorded snapshot but absent after the repair save are exported as removed. An export
date before a first event whose prior state is invalid cannot be reconstructed. That
revision's placements are omitted, and the placement and override collections report `invalid`.
Each revision's placement history is read in document-id-ordered pages of 200
(`PLACEMENT_HISTORY_PAGE_SIZE`), up to a hard bound of 2,000 events
(`PLACEMENT_HISTORY_MAX_SCANNED_EVENTS`) plus one truncation sentinel. A revision beyond that
bound degrades alone. Its placements fall back to the current overlay, and their
`statusHistory` is `unavailable`, never partial history. Other revisions, and the placement
source state, are unaffected. The current overlay stands for the as-of state only if its
`updatedAt` falls, as a Warsaw date, on or before the export date. A later or unreadable
`updatedAt` omits that revision's placements, and the placement and override collections report
`unavailable`. A failed history read still reports the whole placement source `unavailable`. A repair event is recorded after the corrupt overlay's own canonical
`updatedAt`, so it cannot sort before the last recorded change.
Earlier legacy history and successors absent from legacy superseded assignments remain unknown; titles are never used to infer successors. Placements
without history remain current overlays and are never claimed as immutable history.

All source reads produce `SourceState` entries. Rejected reads report `unavailable`;
validated corrupt sources report `invalid`; genuine absent documents report `missing`.
Partial bounded discovery never becomes measured emptiness. Nutrition adherence inherits a
failed or invalid check-in read state rather than claiming no adherence was recorded.
`readAt` is an export/read provenance instant; `newestObservedOn` stays null when the reader supplies no trusted
source-level metadata. Errors or source document paths never enter the exported file.

## Dates, information bounds and determinism

### Recorded advisory flags (#1153, #1165)

The authenticated app captures only the current Warsaw date at initialization, daily
refresh, and check-in/plan/settings/occurrence changes. Capture is independent of
recommendation composition and non-blocking. It does not run in Python sync: days the app
is not opened or refreshed have explicit gaps. Export never writes or retrospectively
evaluates flags against today's mutable inputs.

`flagCaptureService` reads validated recovery, check-in, structured injuries, external
placements (including fixed-activity occupancy), scheduled/active/completed occurrences,
and pinned execution definitions. Injury flags use
`external_plan:<planId>@<revision>:<sessionId>` or `occurrence:<occurrenceId>`;
matching external occurrences are deduplicated and their pinned dose is used when present.
A readable day with zero planned sessions records `false / not_applicable` and
`no_planned_session`, rather than treating rest as a missing session. Failed/corrupt
sources remain `unavailable`/`invalid`, not user non-entry.

Each `users/{uid}/flag_evaluations/{revisionId}` document preserves the evaluator's
definition version, original evaluation instant, inputs and human-readable `threshold`
rule. Its SHA-256 identity excludes the evaluation instant but includes the dated
evaluation, source-evidence digests and optional session scope. Identical retries retain
the original document; changed evidence creates a new immutable revision. A result that
repeats an older revision which is no longer the latest for its flag id and session scope
(for example measured, then `unavailable` after a failed read, then measured again) carries
a `supersedes_revision` input naming the current latest revision, so it is stored as a new
revision with a fresh evaluation instant instead of resolving to the stale original.
`source_revision` and `supersedes_revision` are capture bookkeeping: the export passes them
through, and `FlagStrip` hides them. Captures run one at a time per user so each judges
against the latest stored revision. Rules permit
owner reads/creates only and deny updates/deletes; the parser validates nested values.

The export reads date-ordered pages of 200 with a 2,000-record bound plus one sentinel.
Corrupt history reports `invalid`; failed/truncated reads report `unavailable` and
discard partial results. The source inventory includes `flag_evaluations` and an
optional failure reason. Every date and flag id in the export window is represented;
uncaptured pairs are `null / not_recorded`, with no synthetic inactive history.
Recorded versions retain input transitions. Under the HA7 visible-v1 release gate
([ADR-0054](../adr/0054-ha7-visible-early-warning-release-gate.md)), `illness_anomaly`
exports the captured evaluation of the latest persisted health-anomaly assessment
(`evaluateIllnessAnomalyFlag`); revisions captured before the unlock keep their recorded
`null / not_yet_supported` state with reason `ha7_release_gate_unmet`. No raw
shadow-assessment payload is exposed.

### Derived baseline leaves

`DerivedMetric.metrics` carries individually state-bearing numeric leaves. The
container's scalar `value` is null/`not_applicable` when readable because there
is no single aggregate value. Missing/corrupt/unavailable sources retain their states.
Biometric leaves use the as-of snapshot's 7d/28d readiness and stored averages,
variability and units. Source-specific multisource/identity pipelines are not activated.

Phase 2b adds `<field>_delta28d` leaves (`baselineDeltas.ts` `BASELINE_DELTA_KEYS`):
`biometric_baselines` carries `sleepScore_delta28d` (vs `sleepScore28dAvg`),
`restingHr_delta28d` (`restingHr28dAvg`), `hrvOvernightAvg_delta28d` (`hrv28dAvg`) and
`respirationAvg_delta28d` (`respiration28dAvg`); `subjective_baselines` carries
`<field>_delta28d` for the six check-in scores against `<field>_longAvg`. Each is the as-of day's
value minus its baseline, in the value's unit, rounded to thousandths. It is `measured` only when
the value and the baseline are both measured and describe the same semantic date. Otherwise the
value is null with the worst contributing state (`stale` when a measured value describes an
earlier date). Metrics with no matching baseline, including D−1 `totalSteps`, get no delta.

Subjective baseline computation uses the extracted estimator over the 28 days strictly
before the as-of date. The six dimensions are readiness, sleep quality, fatigue,
soreness, mental stress and motivation on their recorded 1–10 scale; leaves expose
recent/long averages, variability and complete distinct-day counts. Insufficient coverage
leaves averages missing. The service reads enough prior check-ins even for a morning
export, while `facts.checkins` remains bounded to the requested export window.

Calendar dates use Europe/Warsaw helpers. The morning window is today and D−1; planning is
at most fourteen inclusive days; diagnostic accepts the selected range. A caller can narrow
morning/planning but cannot widen their historical windows. Forward-looking travel,
fixed-activity and schedule-window reads reach at most seven days including the as-of date.
Provider detail caps stay six morning activities (segment detail only on D−1), twelve
planning activities with at most twenty segments each, and thirty diagnostic activities
with at most one hundred segments each. Current active goals/constraints remain context.

`totalSteps` retains its D−1 semantic date; unknown duration is not summed as zero. The
builder orders rows by date and stable id and allow-lists every exported field. It strips
account identity keys and redacts known identity values in free text. There is no user id,
e-mail or provider account id in the output. Export remains an explicit user action.

Identical persisted inputs and explicit date/purpose/window produce the same semantic
output; only `exportedAt` and source `readAt` may vary between reads. The pure renderer adds
no clock-dependent content. Contract, JSON Schema, bounds, identity and golden-render tests
run in the normal frontend unit-test CI job; service and button tests cover failed reads,
immutable hashes, deduplication, cancellation and download cleanup. Browser coverage exercises
the actual user action and verifies the downloaded schema on desktop and mobile widths.

## Remaining phase gates

The exporter stays read-only and never runs engine adjudication; Phase 1 extraction (`#1144`) and
the Phase 2 ledger-mode switch-off (`#1167` / `#1254`) are shipped. Client capture cannot fill
earlier missed dates; a qualifying D-EVAL block still requires sufficient recorded flag coverage,
legacy placement history before event recording, and the owner-completed protocol
retest-interval table. Explicit gaps are not passing evidence.

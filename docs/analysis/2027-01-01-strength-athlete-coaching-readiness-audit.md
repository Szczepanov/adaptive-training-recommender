# Strength athlete coaching readiness audit

- **Date:** 2027-01-01. Point-in-time analysis; verify against code before acting on it.
- **Audited source:** `633be794df1538d49bc44ffe3ac26158e1700fa1` on `fix/npm-audit-deps`. The checkout was
  switched to `dependabot/npm_and_yarn/app/firebase-tools-16.0.1` during the audit (`124f7e66`, later
  `de98b667`). `git diff` between `633be794` and `124f7e66` touched only `app/package.json`,
  `app/package-lock.json` and `uv.lock`, so the findings apply to both.
- **Scope:** can a second athlete focused on strength be managed with an external AI and a human coach? No
  production code, schema or rule was changed. All data here is synthetic.

Evidence labels: **[R]** seen at runtime in this audit (test, validator, emulator or browser);
**[S]** read in source; **[D]** taken from documentation only.

> **Follow-up, 2027-01-01.** Four gaps were fixed after this audit. The findings below describe the code as
> audited and are kept unchanged, so do not treat these four as open work.
>
> | Gap | Package | Fixed in |
> |---|---|---|
> | 1. Upcoming sessions missing from the export | WP1 | [PR #1302](https://github.com/Szczepanov/adaptive-training-recommender/pull/1302) |
> | 2. Loads, reps, RPE and maxes missing from the export | WP2 | [PR #1302](https://github.com/Szczepanov/adaptive-training-recommender/pull/1302) |
> | 3. AI prompt and load validation | WP3 | [PR #1302](https://github.com/Szczepanov/adaptive-training-recommender/pull/1302) |
> | 5. Typed maxes replaced by estimates | WP4 | [PR #1301](https://github.com/Szczepanov/adaptive-training-recommender/pull/1301) |
>
> With both in place, the weekly step needs only the **Block Planning** brief and the current plan JSON, not one
> report per session. Maxes typed before the fix must be typed again or confirmed with "Keep this value".
> The owner confirmed that the D-EVAL block had not started, so the export changes go in before it.
> Still open: WP0 and WP5–WP9.

## A. Executive summary

**Can this athlete start today?** Yes, as a supervised pilot with manual steps. Account creation, plan import,
set logging, plan revision and data isolation all work. The weekly review is the weak part.

**Operating model:** Model A, one independent account per athlete. The athlete copies exports to the coach, and
imports the plans they get back. Coach Mode is not needed for the first athlete.

**Main gaps**

1. **The weekly export omits upcoming sessions** unless a session was moved, dropped or replaced. The screen
   says it includes the next 14 days. [R]
2. **The weekly export has no loads, reps, RPE or e1RM.** It reports set counts only. Set detail exists only in
   the per-session "Copy for AI" report. [R]
3. **The AI prompt does not tell the AI how to write loads, RPE or RIR,** and its example exercise list omits the
   conventional deadlift. The importer accepts all of these. [S]
4. **A completed session cannot be corrected, and a missed rep cannot be logged as one.** [S, R]
5. **A tested max typed into Preferences is not kept.** The next logged session can replace it with an estimate. In
   this audit a typed 200 kg deadlift became 187 kg after one set of 3 × 170 kg at RPE 7.5. [R]
6. **There is no annual roadmap format.** A plan covers at most 26 weeks. [R]

**Development before onboarding:** none is strictly required. Gaps 1–3 and 5 should be fixed before this becomes a
routine, because today the coach must collect one report per session by hand.

**Before inviting the athlete,** check that production allows sign-up, that the deployed rules match the
repository, and that bodyweight entry works. This audit used emulators and did not touch production.

## B. Acceptance workflow

| # | Step | Status | Evidence | Limitation |
|---|---|---|---|---|
| 1 | Create an account | Supported and verified | `emailAuthService.ts`; `auth.pw.ts` passed [R] | Production settings not checked; e-mail verification not enforced |
| 2 | Profile without a wearable | Supported with limitations | `OnboardingWizard`, `TrainingSettings`, `Home.ledger.test.tsx` [S] | No training-experience field; a past injury cannot be entered with its real dates |
| 3 | Squat and deadlift goals | Supported with limitations | `validateGoal`, `validatePerformanceTargetForDomain` accepted the examples [R]; ADR-0041 | Deadlift progress uses e1RM only; milestones are separate goals |
| 4 | Import an annual roadmap | Missing | `weekCount: 52` and a `roadmap` field were both rejected [R] | `engine/seasonRoadmap.ts` (ADR-0050) is engine output, not an authored plan |
| 5 | Import current and next mesocycle | Supported with limitations | `validateExternalPlanImport` [R]; `external-coach-round-trip.pw.ts` passed [R] | Use one `planId` per mesocycle; two coexisting plans were covered by a unit test, not in the browser |
| 6 | Open the scheduled workout | Supported and verified | `ledger-today-card.pw.ts` passed [R] | – |
| 7 | Log all set data | Supported with limitations | `SessionEntry`, `SessionRunner`; runner tests passed [R]; ADR-0023 | No missed reps, no backdating, no edits after completion |
| 8 | Recovery and feedback | Supported with limitations | `DailySubjectiveCheckin`, `SessionResponse` [S] | Regional soreness is recorded only with the pain flag |
| 9 | History kept, metrics updated | Supported with limitations | ADR-0034; 681 rules tests passed [R]; `oneRepMax.ts` [S] | Exercise history shows 90 days; no e1RM trend |
| 10 | Export weekly context | Partially implemented | `LedgerExportService` run on synthetic data [R]; ADR-0052 | Gaps 1 and 2 |
| 11 | AI proposes a new microcycle | Supported with limitations | Happens outside the app; `buildAiPromptTemplate` [S] | Gap 3; the AI must return the whole plan |
| 12 | Import and accept the revision | Supported and verified | `external-plan-revisions.pw.ts` passed [R] | – |
| 13 | Past work and original plan intact | Supported and verified | Same spec: immutable revision and activation [R] | – |
| 14 | No cross-account access | Supported and verified | Emulator probe below [R]; ADR-0002 | Deployed rules not compared |

### Capability matrix

| Area | Status | Key files and symbols | Limitation | Action | Priority |
|---|---|---|---|---|---|
| Identity and isolation | Ready | `firestore.rules` `isOwner` | Three browser settings are not stored per user [S] | Separate browser profile per athlete | Must (process) |
| Strength goals | Usable | `performanceTargetPolicy.ts` | No baseline or milestone field | Use goal text and dated goals | – |
| Tested maxes | Gap | `usePreferences.ts` `updateEstimated1Rm`, `oneRepMaxWriteback.ts` | Typed values are not marked `manual`, so estimates replace them [R] | WP4 | Must |
| Deadlift 1RM test | Gap | `exerciseAssessmentBridge.ts` | Only bench and squat have a protocol | WP6 | Should |
| Long-term plan | Gap | `externalPlanV6.ts`, `EXTERNAL_PLAN_MAX_WEEKS` | 26 weeks, 120 sessions | Plan `notes` now; WP8 if needed | Could |
| Plan import | Ready | `externalPlanValidation.ts`, `externalPlanImportPreflight.ts` | Unknown step fields are silently accepted [R] | WP3 | Should |
| Load prescription | Usable | `loadDisplay.ts` `formatSessionLoad` | %1RM is never turned into kg | Author kg | – |
| Set logging | Usable | `useSessionRunner.ts`, `repetitionSubmit.ts` | No missed reps or late edits | WP5 | Should |
| Recovery and injury | Usable | `redFlagPause.ts`, `InjuryConstraint` | Injury edits overwrite; no change log | Accept | – |
| Progress view | Usable | `StrengthOverloadHistory.tsx`, `goalProgress.ts` | 90-day table, no e1RM trend | WP7 | Could |
| Weekly AI export | Gap | `ledgerExportService.ts` `readPlans`, `ledgerStructuredWork.ts` | Gaps 1 and 2 | WP1, WP2 | Must |
| Longer AI export | Gap | `window.ts` `PURPOSE_BOUNDS` | The UI offers 2 or 14 days | WP7 | Could |
| Coach access | Absent | – | No delegation of any kind | Do not build yet | Won't (now) |

## C. Gaps by priority

- **Must:** upcoming sessions in the export (WP1); set-level strength data and e1RM in the export (WP2);
  tested maxes kept (WP4); production checks before inviting the athlete (WP0).
- **Should:** AI prompt and load validation (WP3); corrections after completion and missed reps (WP5);
  deadlift 1RM protocol (WP6).
- **Could:** mesocycle-length export and trend (WP7); authored annual roadmap (WP8).
- **Won't, for now:** Coach Mode; in-app programming; automatic progression; %1RM-to-kg conversion; diagnosis or
  rehabilitation advice.

## D. Minimum workflow available today

**Once**

1. The athlete creates their own account on their own device. They keep the password. The coach never signs in
   as the athlete.
2. The athlete agrees to health data being pasted into the external AI and shared with the coach.
3. They finish onboarding, then set equipment, time limits, known injuries and bodyweight.
4. They write each tested max and its date in the goal description, which the export includes. Record the squat test
   as an assessment as well. Do not rely on a max typed into Preferences, because a later session can replace it.
5. They add four goals: two for 2027-12-31 and two mid-year milestones.
6. The coach and AI write the annual roadmap outside the app, and summarise it in each plan's `notes`. The
   latest revision's notes appear in the export. [R]
7. They import the current mesocycle and the next one under different `planId` values, with loads in kg.

**Each training day:** check in, start today's session, log each set with load, reps and RPE or RIR, and check
the numbers **before** tapping finish. Log a missed rep as the reps completed, plus a note. Log on the day.

**Each week**

1. The athlete copies the **Block Planning** brief, plus the "Copy for AI" report for each session.
2. The coach gives the AI both, together with the current plan JSON. The plan JSON covers gap 1.
3. The AI returns the full plan with `revision` raised by one. The coach reviews it before sending it on.
4. The athlete imports it, reads the differences and confirms. Moves made in the old revision are reset.

**Each mesocycle:** retest or review maxes, check the milestones, then import the next plan.

No step shares credentials, edits the database directly or bypasses validation.

## E. Roadmap

Effort is relative: S, M or L. No package adds engine features (ADR-0052).

**Timing constraint.** The owner's own D-EVAL block uses the same export. The tracker records a decision to
freeze exports before that block, and this audit could not tell whether the block is running. WP1–WP3
change what that block measures, so the owner must decide whether to ship them before, during or after it.

### Phase 0: pilot

**WP0. Production readiness check (S)**

- **Problem:** emulator results do not prove that production is configured the same way.
- **User value:** the athlete does not hit a broken sign-up or save on day one.
- **Solution:** sign up with a throwaway account; enter bodyweight; compare deployed rules; run one week of
  workflow D.
- **Reuse:** the existing rules drift check. **Architecture, migration:** none. **Depends on:** nothing.
- **Accept when:** every workflow D step succeeds in production and a second account sees none of the data.
- **Test:** manual checklist. **Privacy:** synthetic data only; the owner handles deleting the test account.

### Phase 1: reliable weekly loop

**WP1. Upcoming sessions in the export (M)** — *Done, [PR #1302](https://github.com/Szczepanov/adaptive-training-recommender/pull/1302)*

- **Problem:** `readPlans` exports only stored placement changes, so an untouched plan shows
  "none after" the export date.
- **User value:** the AI sees what is already planned before it changes anything.
- **Solution:** resolve the next 14 days from the active plan and include each session's prescription.
- **Reuse:** `activeExternalPlanService.getGovernedPlanDays`, which the engine-mode brief already relies on in
  part, and `exportCompletedWorkoutToJson` prescription shapes.
- **Architecture:** resolve in the service; keep `buildLedgerExport` pure. Mark each row as *authored* or
  *changed by the athlete*. Extend the v1 contract additively, and do not write placement records.
- **Depends on:** the D-EVAL timing decision. That block's C1 measure also relies on placement records, so this
  package must not redefine C1.
- **Accept when:** an untouched plan exports all sessions in the window with loads; moved and dropped sessions
  appear once; overlapping plans follow the Plan screen; a failed read says *unavailable*.
- **Test:** the scenario used in this audit, schema contract, golden file, one browser test.
- **Migration:** none. **Privacy:** same account, same reads; identity stripping still applies.

**WP2. Set-level strength data in the planning export (M)** — *Done, [PR #1302](https://github.com/Szczepanov/adaptive-training-recommender/pull/1302)*

- **Problem:** performed training is reduced to exercise and set counts.
- **User value:** one copy replaces a brief plus three to five session reports.
- **Solution:** add, per exercise, planned against performed sets with kg, reps and RPE or RIR, plus current e1RM
  with its source and date.
- **Reuse:** `completedWorkoutJsonExport.ts`; the stored `estimated1RmKg` values. Do not calculate e1RM again.
- **Architecture:** planning purpose only, with a size cap and an explicit count of anything left out. The daily
  brief stays short.
- **Depends on:** the D-EVAL timing decision; it can share a contract update with WP1.
- **Accept when:** exported sets match the session report; warm-ups are marked; missing effort reads
  *not recorded*; the size stays within the agreed cap.
- **Test:** parity test against the session report, cap test, golden file. **Migration:** none.
- **Privacy:** adds detail to text the athlete already chooses to share; session notes need redaction as today.

**WP3. AI prompt and load validation (S)** — *Done, [PR #1302](https://github.com/Szczepanov/adaptive-training-recommender/pull/1302)*

- **Problem:** the prompt omits load, effort, tempo, alternatives and stop conditions. The validator also accepts a
  `percent_one_rm` load without `percent`, and unknown step fields.
- **User value:** the AI writes usable loads, and mistakes are caught before import.
- **Solution:** describe those fields and add the main barbell lifts to `buildAiPromptTemplate`. Reject a
  percentage load without a number. Report unknown step fields as a warning.
- **Reuse:** the validator and the preflight findings list. **Architecture:** no schema version change.
- **Depends on:** nothing technical; same timing decision.
- **Accept when:** a prompt example with kg, RPE and back-off sets validates, and the malformed load is rejected.
- **Test:** validate the prompt's own example in a unit test. **Migration:** apply the stricter check at import
  only, so stored plans stay readable. **Privacy:** none.

**WP4. Keep tested maxes (S)** — *Done, [PR #1301](https://github.com/Szczepanov/adaptive-training-recommender/pull/1301)*

- **Problem:** `updateEstimated1Rm` saves a number without marking it `manual`. `applyOneRepMaxDerivation` treats an
  unmarked value as replaceable. The form also saves only the older field but shows the newer one first, so an edit made
  after the first estimate appears to have no effect [S].
- **User value:** deadlift goal progress does not drop below a real tested max after an easy week.
- **Solution:** save typed values as `manual`, in both fields, and show whether a value was typed or estimated. Let the
  athlete switch back to automatic estimates.
- **Reuse:** `estimated1RmSources`, which already protects `manual` values [R].
- **Architecture:** restores the intent of ADR-0021; no new field. **Depends on:** nothing.
- **Accept when:** a typed max survives later sessions, edits show at once, and clearing it resumes estimates.
- **Test:** hook test, and a typed-max-then-session regression test.
- **Migration:** existing unmarked values cannot be told apart, so leave them and ask the user to confirm.
- **Privacy:** none.

### Phase 2: accurate strength records

**WP5. Corrections after completion and missed reps (L)**

- **Problem:** rules require at least one rep and freeze sets once a session is complete.
- **User value:** a typing mistake no longer distorts history and e1RM for good.
- **Solution:** an append-only correction to a completed session, and an explicit missed-attempt marker.
- **Reuse:** `diaryMutations`, `buildSetCorrection`. **Architecture:** needs an ADR, because it changes the
  completed-session rule in ADR-0023. Derived values must recalculate from corrected sets.
- **Depends on:** pilot evidence, and a check of the compiled rules size, which has limited headroom [D].
- **Accept when:** original and corrected values are both kept; history, e1RM and export agree; missed reps add no
  tonnage. **Test:** rules emulator, concurrency, offline, migration of old sessions.
- **Migration:** additive; old sessions read unchanged. **Security:** owner only, no hard deletes.

**WP6. Deadlift 1RM protocol (S)**

- **Problem:** a tested deadlift cannot count as a measured result.
- **User value:** the main goal is judged on a real test. **Solution:** add a protocol and its exercise bridge.
- **Reuse:** the back squat protocol and ADR-0046. **Architecture:** registry entry; check whether it needs a
  knowledge claim (ADR-0033). **Depends on:** nothing.
- **Accept when:** a recorded test takes precedence over e1RM for the deadlift goal, and only for that lift.
- **Test:** bridge, goal progress, export. **Migration:** none; typed maxes remain. **Privacy:** none.

### Phase 3: longer-term review, only if the pilot needs it

**WP7. Mesocycle export and trend (M)**

- **Problem:** the UI exports at most 14 days. **User value:** block reviews without collecting old reports.
- **Solution:** a mesocycle range with weekly totals per lift: sets, tonnage, top set, e1RM.
- **Reuse:** the `diagnostic` builder already accepts a longer window [R]; `overloadHistory.ts` has the totals.
- **Architecture:** summarise, do not list every set. **Depends on:** WP2.
- **Accept when:** totals match the history table, and gaps are labelled. **Test:** totals parity, size cap.
- **Migration:** none. **Privacy:** a longer window shares more, so show the range before copying.

**WP8. Authored annual roadmap (M)**

- **Problem:** the year plan lives in plan notes and is repeated by hand.
- **User value:** one place for phases, milestones and review dates.
- **Solution:** a small, versioned, display-and-export-only document. It must not schedule sessions.
- **Reuse:** goals for targets; the plan revision pattern. **Architecture:** ADR required; keep it separate from
  `seasonRoadmap.ts` so there is no second planning authority.
- **Depends on:** evidence that notes are not enough. **Accept when:** it can be imported, revised and exported, and
  past revisions are kept. **Test:** validator, rules, export.
- **Migration:** new collection. **Security:** owner-only rules with cross-account tests.

### Phase 4: Coach Mode, deferred

**WP9. Delegated coach access (L)**

- **Problem:** manual exchange does not scale. Consider it at two or more active athletes, or if exchange remains the
  main complaint after Phase 1.
- **User value:** less copying. **Solution, if triggered:** start with read-only access, invited by the athlete.
- **Reuse:** the same export and import contracts. **Architecture:** ADR and threat model first; grants stored under
  the athlete, with scope, expiry and revocation.
- **Depends on:** Phases 1 and 2. **Accept when:** knowing a UID gives no access; revocation is immediate; every
  coach action is attributable; the athlete still confirms plan changes.
- **Test:** full rules matrix for granted, expired, revoked and unrelated users. **Migration:** none for existing
  accounts, which stay closed by default.

## F. Examples

All files are in [`2027-01-01-strength-athlete-examples/`](./2027-01-01-strength-athlete-examples/).

| Example | File | Validation |
|---|---|---|
| Strength goals and milestones | [`strength-goals.json`](./2027-01-01-strength-athlete-examples/strength-goals.json) | Passed `validateGoal` and `validatePerformanceTargetForDomain` |
| Season roadmap | none | **No contract exists.** Use plan `notes` plus dated goals |
| Mesocycle with sessions | [`mesocycle.json`](./2027-01-01-strength-athlete-examples/mesocycle.json) | Passed `validateExternalPlanImport` (`external-plan@6`) |
| Revised upcoming microcycle | [`mesocycle-revision-2.json`](./2027-01-01-strength-athlete-examples/mesocycle-revision-2.json) | Passed the same check and `validateReplacementsAgainstPrevious` |
| Weekly context export | [`weekly-export-actual-output.md`](./2027-01-01-strength-athlete-examples/weekly-export-actual-output.md) | Real output from before the follow-up fixes; its JSON form passed `ledgerExport.schema.json` |

The goals are validator inputs, not an import file: goals are entered in the app. Loads are placeholders,
not a training recommendation. The weekly export shows gaps 1 and 2 directly: sessions are planned for the next day,
yet it lists none, and the logged sets have no weights.

There is no partial-week format. A revision must repeat every session in the plan, and any left out is removed.
This is the changed part:

```json
{
  "planId": "synthetic-2027-m1",
  "revision": 2,
  "sessions": [{ "id": "w2-squat-r2", "replacesSessionId": "w2-squat" }]
}
```

The excerpt is not importable alone; use the full file.

## G. Answers

1. **Can I onboard this athlete today?** Yes, as a supervised pilot, once the WP0 production checks pass.
2. **Can I manage them with an external AI without changing the app?** Yes, using workflow D. Expect to collect one
   report per session, keep the plan JSON at hand, and keep the annual roadmap outside the app.
3. **What is the smallest set of changes?** WP1 to WP4.
4. **Is Coach Mode needed now?** No. It adds security risk without removing any blocker for one athlete.
5. **What should be built next?** WP1. The screen promises upcoming sessions that the export does not contain, and the
   AI needs them to revise a plan safely.

## Where the evidence differed from the brief

- The engine no longer runs planning by default. Ledger mode is the default, so imported sessions run as authored.
- "Season roadmap" exists in the code, but only as engine output. It cannot be imported.
- A wearable is not required in ledger mode.

## What was run

| Check | Result |
|---|---|
| Unit tests: sessions, ledger, derived, workouts, components, related services | 330 files, 4,079 tests passed |
| Full Firestore rules emulator suite | 38 files, 681 tests passed |
| Isolation probe: another user and an anonymous client against 54 collections and 5 nested paths | 716 of 716 attempts denied |
| Follow-up probe on collections with fixed document ids, with the owner as control | All denied; owner could read |
| Browser tests: sign-up, coach round trip, revisions, today card, export, copy for AI | 15 of 15 passed |
| Example validation and export with synthetic data | Passed; gaps 1 and 2 reproduced |
| Typed max followed by a logged session | Typed value replaced; gap 5 reproduced |

- The first browser run failed in all 15 tests because the Playwright browser for the installed version is missing.
  The passing run used an older Chromium already on the machine, through a temporary configuration.
- The probes and export scenario were temporary scripts and are not in the repository.
- **Not run:** `make verify`, the full unit suite, Python tests, simulations, mobile browser tests.
- **Not checked:** production configuration, deployed rules, real-device offline use, a live external AI round trip.

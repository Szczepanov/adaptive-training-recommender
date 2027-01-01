# Implementation Plans

**HYROX goal-entry delivery (2026-10-10):** the [event-taxonomy plan](./2026-10-05-event-taxonomy-fitness-race-hyrox.md)
has an implemented goal-entry slice for HYROX Open Singles with explicit generic training
and taper guidance. The full P0 planning system remains pending ADR-0048 acceptance;
format-specific workouts, coverage, generated plans and calibration have not shipped.

Plans describe **how a change gets made**. They are mutable working documents with a
status lifecycle, and they are expected to go stale — that is what `Superseded` and
`Archived` are for.

This is deliberately different from [`docs/adr/`](../adr/), which records **what was
decided and why** and is immutable once accepted (ADR-0001). If a plan proposes a
decision, that decision belongs in an ADR; the plan references it.

```text
docs/analysis/   point-in-time audits    "what is true today"    dated, never edited
docs/adr/        decisions               "what we chose, why"    immutable once accepted
docs/plans/      execution               "how we get there"      mutable, status-tracked
docs/architecture/  living reference     "how it works now"      updated with the code
```

---

## Immediate backlog sequence (#962, reconciled 2026-11-22)

**Product direction: [ADR-0052](../adr/0052-user-ledger-and-external-ai-planning-authority.md)
is accepted, and Phase 2 (ledger mode default) is live (`#1254`).** The app acts as a user
ledger, planning sits with an external AI, and the legacy engine stays frozen behind the
default-off `engineRecommendationsEnabled` rollback setting. The phase order is ADR-0052's own;
each step is gated on the previous one, and no dates are committed:

1. **Phase 0 (freeze, in effect):** engine-authority-only issues are closed as parked (`#637`,
   `#642`, `#648`, `#649`, `#872`). Seven more are re-scoped to their ledger and data-integrity
   work (`#638`–`#641`, `#643`–`#645`). See `#962` for each reason.
2. **D-CI, Phase 1, and D-EXPORT v1 (shipped):** the dependency-based simulation trigger
   (`#1143`, delivered in `#1146`), Phase 1 behaviour-preserving extraction (`#1144`, complete
   through `PR1-12` `#1187`), and `D-EXPORT v1` (`#1145`: design + `D-EVAL` criteria in
   `#1149`, owner decisions in `#1150`, pure builder `#1155`, service/UI `#1159`, recorded flags
   and baseline deltas in `#1181`) are shipped.
3. **Phase 2 switch-off, HA7 `visible-v1`, and Lane E Phases 1–4 (shipped):** Phase 2 (`#1167`,
   `P2-1`…`P2-8` through `#1254`) made ledger mode the default alongside `D-TRAVEL` and the v6
   round-trip E2E after the actual-device acceptance evidence below passed. Tier 1 health-anomaly
   early warnings and the live `illness_anomaly` `D-FLAG` (`#1263`,
   [ADR-0054](../adr/0054-ha7-visible-early-warning-release-gate.md)) and Lane E export work —
   Phase 1 session report (`#1258`), Phase 2 compact morning export and chat checkpoint (`#1260`),
   `#1261` pre-block session-report gaps (`#1264`), Phase 4 refresh export (`#1265`), Phase 3A–3C
   placement outcomes and overrides (`#1266`–`#1268`), `movedFrom` move-chain tracking (`#1269`),
   `#1276`/`#1277` compact morning renderer refinements, `#1278` repo hygiene and docs sync, and
   `#1279` closing `#1261`'s remaining Phase 1 session-report, stable-injury-id, and legacy-overlay
   gaps — are also shipped.
4. **Qualifying D-EVAL block (ready to start: owner pre-block sign-offs (D1–D4) recorded 2026-11-22):**
   at least four weeks (28 consecutive Warsaw dates) with `engineRecommendationsEnabled` off.
5. **Explicit go/no-go result**, then Phase 3 (retire).

Device acceptance was required before Phase 2, because Phase 2 makes the session runner
the main surface. The owner ran the
[actual-device checklist](../ops/actual-device-backlog-acceptance.md) before merging #1254
on 2026-11-13 and confirmed on 2026-11-14 that every check passed:

1. **#897:** actual-phone draft/reload, offline-save/reconnect, single-occurrence and
   cold-offline checks passed. #897 closed 2026-11-14; its post-block repeat readout
   moved to the qualifying D-EVAL block and Phase 3 goal-benchmarks gate.
2. **#895:** real Garmin arrival/re-sync and actual-device checks passed. #895 closed
   2026-11-14; the legacy history/fatigue/microcycle migration is parked under ADR-0052 (#872).
3. **#725/#726 and #727–#729:** real-device, keyboard and screen-reader checks passed; the
   issues (and the #734 tracker) are closed.

Owner pre-block decisions (`2026-11-22`): in
[the D-EVAL criteria doc](../analysis/2026-10-25-adr-0052-d-eval-criteria.md) and
[the ledger export AI-content plan](./2026-11-14-ledger-export-ai-content.md), the owner recorded
the §3 6-protocol schedule (`90d`/`180d`) and cited PubMed/PMC `cv_pct` measurement noise, the
Oct 19–25 `"before"` and automatic `[OD4]`/`[OD5]` adherence baselines, live `illness_anomaly`
inclusion in `C3`/`OD8` ([ADR-0054](../adr/0054-ha7-visible-early-warning-release-gate.md),
`OD9`–`OD10`), and the Phase 2c checkpoint incomplete-read rule. On the same date, `#919` was
closed ([ADR-0051](../adr/0051-cross-source-workout-step-identity.md) **Deferred**), `#643` was
closed (Google Health OAuth kept in personal-use Testing Mode;
[MS](./multisource-health-and-recovery-ingestion.md) **Archived**), and `#645` was closed
([ES](./eight-sleep-direct-recovery-ingestion.md) **Archived**, default-off).

Still open:

1. **Qualifying 28-day D-EVAL block (ready to run):** at least 28 consecutive Warsaw dates with
   `engineRecommendationsEnabled` off (no earlier than `2026-12-11`), followed by an explicit
   go/no-go result -> Phase 3 engine retirement.
2. **`#640` (OV7 real event outcome capture):** event-driven ledger capture as real events/blocks
   complete (see the `OV` row below).

#896 uses the issue's explicit athlete-report option for completion fraction; an automatic
fraction/provenance schema is not required to finish that contract. Its
[acceptance audit](../analysis/2026-10-18-issue-896-completion-missingness-acceptance.md)
records the criterion evidence and added browser persistence proofs. The #806 anchor
readout and taper suppression are engine authority and are parked under ADR-0052.
Actual-device acceptance for #897, #895 and #725–#729 passed (owner, before #1254).

## Status lifecycle

Status answers **"is the design agreed?"** — separately from **"can work start now?"**,
which is what `Blocked by` answers. Conflating the two made the table unusable: an earlier
revision marked all six phases `Ready` while four of them depended on phases that had not
landed.

| Status | Meaning |
|---|---|
| `Draft` | Being written; design not agreed. |
| `Approved` | Design agreed and decisions taken. **May still be blocked** — check `Blocked by`. |
| `Ready` | Approved **and** every dependency has landed. Work can start today. |
| `In progress` | Work started. |
| `Implemented` | Delivered. Retained for the reasoning, not as instructions. |
| `Superseded` | Replaced by a later plan (link it). |
| `Archived` | No longer pursued. Say why. |

`Approved → Ready` is a mechanical transition: it happens when the last blocker lands, and
requires no new decision.

Every plan carries `Status`, `Blocked by`, and `Unlocks` in its header. **Dependencies are
declared per work item, not only per phase** — a phase can be part-startable, and saying
"depends on nothing" at the header while an individual item requires the Phase-0 harness is
how a plan stops being executable.

A dependency being satisfied is not always enough to make optional capability work startable.
Where a plan declares an explicit **usage trigger**, the trigger is part of `Blocked by` even
when every code dependency has landed. This keeps capability numbering from silently becoming
a delivery queue.

---

## Current plans

Issue #927 event-bound development authority: **Implemented** (PR #1058, 2026-10-14) under
[`2026-10-14-issue-927-development-authority.md`](./2026-10-14-issue-927-development-authority.md).
It adds explicit optional binding, reviewed date-local block authority,
existing dose/capacity packing, exact VO2 execution, support-role gates, forecast segments
and pinned replay/Context Brief v6 readouts.

The implementation plan for Firestore Security Rules modularization, build pipeline, and expression-budget optimization is [`2026-10-08-firestore-rules-modularization-and-budget-refactor.md`](./2026-10-08-firestore-rules-modularization-and-budget-refactor.md) — **Implemented** for modularization and deployment tooling (numbered `app/rules/` modules, deterministic assembly, `MAX_MINIFIED_RULES_BYTES` guard, guarded minified rules-only deployment, and normalized drift comparison; production rules deployment is live in the release workflows, and `#1273` ordered the rules drift gate and deploy ahead of Hosting in `.github/workflows/deploy-frontend.yml`). Subsequent rules-scope and compiled-size headroom are governed by [ADR-0053](../adr/0053-firestore-rules-scope.md) and applied in `#1201` (`#1203`) and `#1202` (`#1229`–`#1232`, `#1236`), keeping tenant isolation, immutability, state machines, bounds, and cross-document integrity enforced in rules while moving nested domain-value validation to write-side TypeScript validators (with diary entries and `competition_outcomes` remaining the ADR-0053 follow-up collections). The original 2026-10-08 latency and AST-reduction targets remain unbenchmarked estimates, not verified platform results.

Issue #933 forecast authority handoff: **Implemented**. Forecasts use date-local
ownership segments and the production Evergreen seed, verified by live-parity,
accounting and terminal-recovery simulation regressions. Projected work may seed forecast
strategy/dose/capability evidence but never fabricates canonical performed-stimulus recency.
See [`recommendation-engine.md`](../architecture/recommendation-engine.md) for the contract;
long-horizon development (#927, delivered), season coordination (#929, delivered in #1059–#1061: see
[ADR-0050](../adr/0050-season-roadmap-event-roles.md)), and
post-event focus eligibility remain outside this change (policy ownership of phase horizons
delivered in #928).

The implementation plan for GitHub issue [#953](https://github.com/Szczepanov/adaptive-training-recommender/issues/953)
(rejected `daily_recommendations` writes: catalog bindings, expression budget, wholesale audit replacement) is
[`2026-10-01-issue-953-recommendation-write-rejections.md`](./2026-10-01-issue-953-recommendation-write-rejections.md) — **Implemented**.
It resolved the emulator's misleading 1000-expressions error across three distinct defects: D1 permitted optional FIT workout fingerprints on catalog session bindings in `firestore.rules`; D2 restructured update rules with single `diff().affectedKeys()` caching, ternary adherence dispatch, and section-selective validation to restore ≥ 40 pad-term headroom; D3 switched Firestore writes to explicit top-level field merges, preventing nested audit corruption. E2E console traps and V7 gate replacement now pass cleanly.

The implementation plan for GitHub issue [#893](https://github.com/Szczepanov/adaptive-training-recommender/issues/893) is [`2026-09-29-issue-893-external-coach-round-trip.md`](./2026-09-29-issue-893-external-coach-round-trip.md) — **Implemented**. All acceptance criteria and 12 browser variant proof slots (V1–V12) are verified green; H1–H4 integration gaps are resolved with passing regressions (PR #964, #953, #998). Follow-ups #940, #941 and #945 are resolved.
The implementation plan for GitHub issue [#894](https://github.com/Szczepanov/adaptive-training-recommender/issues/894)
(versioned Context Brief export contract) is
[`2026-09-29-issue-894-context-brief-contract.md`](./2026-09-29-issue-894-context-brief-contract.md) — **Implemented**.
PR #922 completed the v3 contract: identity/versioning, canonical completed-training authority,
morning canonical adherence, source-state/currency semantics, purpose budgets, goldens and
service-built artifact regressions. Later semantic versions may advance independently when another
feature changes the exported API; #893's round-trip work is one such extension.

The scoped design for GitHub issue [#897](https://github.com/Szczepanov/adaptive-training-recommender/issues/897)
(first-class periodic physical-capital assessments) is
[`2026-09-30-issue-897-physical-capital-assessment-history.md`](./2026-09-30-issue-897-physical-capital-assessment-history.md) — **Implemented** (#897 closed 2026-11-14; the real post-block repeat readout moved to the ADR-0052 D-EVAL / Phase 3 goal-benchmarks gate): [ADR-0046](../adr/0046-first-class-raw-assessment-trial-evidence.md) accepted 2026-09-30; PR A merged ([PR #942](https://github.com/Szczepanov/adaptive-training-recommender/pull/942)); PR B merged ([PR #944](https://github.com/Szczepanov/adaptive-training-recommender/pull/944)); PR C ([PR #948](https://github.com/Szczepanov/adaptive-training-recommender/pull/948): WP6 history/comparability, WP7.1 CSV export, WP3.4 body-mass context, ADR-0047 proposal) merged, plus post-merge review hardening. #897 was reopened 2026-10-01. WP6.6 fixed-load velocity (design: [ADR-0047](../adr/0047-fixed-load-velocity-assessment-series.md)) merged in [PR #1016](https://github.com/Szczepanov/adaptive-training-recommender/pull/1016) on 2026-10-09; WP8.0 merged in [PR #1033](https://github.com/Szczepanov/adaptive-training-recommender/pull/1033) on 2026-10-09 and WP8.1 in [PR #1036](https://github.com/Szczepanov/adaptive-training-recommender/pull/1036) on 2026-10-10. WP8.3 merged in [PR #1042](https://github.com/Szczepanov/adaptive-training-recommender/pull/1042) on 2026-10-11. WP8.2 production review/export merged in [PR #1043](https://github.com/Szczepanov/adaptive-training-recommender/pull/1043) on 2026-10-12 (08:54 Warsaw). Real-device acceptance subsequently passed before #1254 (2026-11-13), and the comparable post-block repeat readout moved to the ADR-0052 D-EVAL / Phase 3 goal-benchmarks gate. See the [post-merge acceptance audit](../analysis/2026-10-12-issue-897-postmerge-acceptance.md) for all criteria, missing inputs and the collection/readout procedure. PR B2 shipped in [PR #963](https://github.com/Szczepanov/adaptive-training-recommender/pull/963), with parser-v2 hardening in [PR #984](https://github.com/Szczepanov/adaptive-training-recommender/pull/984). It is a scoped implementation design only; [`performance-outcome-validation.md`](./performance-outcome-validation.md) remains the sole canonical OV status board.

The plan for GitHub issues [#981](https://github.com/Szczepanov/adaptive-training-recommender/issues/981)
(OpenBar `analysis-v1` velocity import) and [#982](https://github.com/Szczepanov/adaptive-training-recommender/issues/982)
(WL Analysis vs OpenBar agreement report) is
[`2026-10-03-issues-981-982-openbar-velocity-import-and-agreement.md`](./2026-10-03-issues-981-982-openbar-velocity-import-and-agreement.md) — **Implemented** (PR-1 #987, PR-2 #988, and PR-3 #989 merged): all six decisions resolved 2026-10-03, with review hardening enforcing parser-version-homogeneous reports and fingerprinting only the active OpenBar derivation configuration.
It is evidence-only, with no policy change, building on #984 (`wl-analysis-csv-v2`) and #988 (OpenBar import); real-lift validation and the downstream pre-registered Szczepanov/openbar#79 study remain external/private-file work by design.

The combined delivery record for GitHub issues [#459](https://github.com/Szczepanov/adaptive-training-recommender/issues/459),
[#460](https://github.com/Szczepanov/adaptive-training-recommender/issues/460), and
[#461](https://github.com/Szczepanov/adaptive-training-recommender/issues/461) is
[`2026-09-08-issues-459-461-sequencing-and-occupational-context.md`](./2026-09-08-issues-459-461-sequencing-and-occupational-context.md);
the implementation is merged in [PR #471](https://github.com/Szczepanov/adaptive-training-recommender/pull/471).

The latest full-plan audit is [`2026-09-17-plan-status-reconciliation.md`](../analysis/2026-09-17-plan-status-reconciliation.md).
It reconciles the remaining evidence/activation gates, recent merged delivery work, and the
historical companion documents that are not independent status boards.

The plan for GitHub issue [#746](https://github.com/Szczepanov/adaptive-training-recommender/issues/746)
(Day-2 strength after lower-body strain; Week-2 strength under travel) is
[`2026-09-24-issue-746-strength-sequencing-and-travel-week-credit.md`](./2026-09-24-issue-746-strength-sequencing-and-travel-week-credit.md) — **Implemented**,
with decisions D1–D4 delivered (`POLICY_VERSION = 2026-09-strength-deferral-forecast-credit-aging-v1`) and the WP3.0
[forecast-credit parity analysis](../analysis/2026-09-24-issue-746-forecast-credit-parity.md).

The [strength, speed and power performance-goals plan](./strength-speed-power-performance-goals.md) is **In progress**, sourced from the [2026-09-19 performance-goal gap analysis](../analysis/2026-09-19-strength-speed-power-performance-goal-gap.md). Stage 1 (PG0–PG4.5) is **Implemented** under [ADR-0041](../adr/0041-strength-speed-power-performance-goals.md): a typed metric + canonical subject/test contract for one strength (`conventional_deadlift` 1RM), one speed (`sprint_10m_standing-r1`) and one power (`cycling_5s_peak_power-r1`) target, athlete-facing target UX, honest current-evidence/progress projection, and an advisory goal-feasibility layer (strength family only; speed/power report `insufficient_evidence` pending reviewed rate-of-change evidence) that reports plausibility, confidence, required change, capacity factors and evidence provenance without rewriting the athlete's goal or becoming prescription authority. It has **no recommendation authority yet**. PG5.1 (a typed `PerformanceGoalDemand` projection threaded into `UserContext`) and PG5.2 (a reviewed planning-rule registry/coverage classifier in `performanceGoalPlanningRules.ts`, keyed to `WorkoutDefinition.blocks[].steps[].exerciseId`) are now **Implemented**, but both are deliberately unread by any planning code — `performanceGoalDemand.architecture.test.ts` and `performanceGoalPlanningRules.architecture.test.ts` each enforce that structurally. PG5.2's classifier tests also confirmed two concrete catalog gaps against the live workout catalog: no active workout gives direct coverage to `conventional_deadlift` or to the cycling 5 s peak-power exercise `bike_sprint_power`. PG5.3–PG5.4's live wiring, PG6 (catalog audit — now scoped by PG5.2's confirmed gaps), PG7 (weekly-allocation authority wiring), PG8 (formal outcome evaluation) and PG9 (progression automation) remain Draft/not started and require their own policy verification, `POLICY_VERSION` bump and simulation review before typed performance targets can affect weekly allocation or session selection. A recommended sequencing for that remaining work, plus a real open design question in `weeklyAllocation.ts`'s reservation search that needs its own ADR before PG7, is recorded in [the Stage 2 weekly-allocation integration-points analysis](../analysis/2026-09-19-stage2-weekly-allocation-integration-points.md).

The [cycling-primary hybrid evaluation plan](./cycling-primary-hybrid-evaluation.md) has
delivered opt-in deterministic persona scenarios (H1), outdoor easy-cycling equipment
specificity plus an anchor-date coverage-ordering fix (H2/H2b), an H3 investigation that
verified existing authored-block/replacement contracts, and explicit rest-day authoring
under [ADR-0035](../adr/0035-explicit-rest-day-authoring.md) (H3-rest, delivered). H4
intraday windows/reassessment is accepted in
[ADR-0036](../adr/0036-intraday-training-windows-and-reassessment.md) and **Implemented**:
D-TIME (`localInstant.ts`), D-LEDGER's pure engine (`dailyLedger.ts`), D-PLACEMENT's
bundle-placement engine, D-REASSESS's pure `reassessDependentBundleMember`
(`intradayReassessment.ts`, #442) and D-AUDIT's decision store (`intradayDecision.ts`,
issue #443) are all delivered; #434 PR 1 bound the v4 primary session to the source-neutral
launch path (#440), PR 2 added external-plan occurrence tracking (#445), PR 3
Phases 1-2 (#448) added D-WINDOW's real per-window exclusivity, atomic re-import
supersession, and D-LEDGER's persisted date-level reservation aggregate, and PR 3 Phase 3
(#450, #451, #454) added the bundle-member adjudication loop
(`services/intradayBundleMemberAdjudication.ts`) and its `Home.tsx` wiring -- giving
`reassessDependentBundleMember` and the decision store their first live caller, so a
non-primary member is now reassessed, reserved and emitted as an `additionalSessions`
binding. PR 3 Phase 4 (#465) now renders that binding and routes eligible starts through
the atomic occurrence/ledger claim with rollback on launch failure. PR 3 Phase 5 now
captures the post-AM `immediate` `SessionResponse`, including completion fraction,
unexpected fatigue, and notes; multi-region tissue feedback remains in the daily
check-in as the canonical tissue authority. PR 3 Phase 6 applies the cumulative
`2026-09-h4-intraday-bundle-member-launch-v1` policy contract, completing the live H4
release. The [bundle-launch plan](./h4-434-pr3-bundle-second-member-launch.md) records the
delivered phases. Beyond PR 3, H4's ledger remainder/admission is now a real ranking input
in the rolling forecast (`planner.ts`'s `evaluateProjectedDate`, PR #474), and the three
narrower ad hoc fixed-activity dedup mechanisms that PR left un-unified are now unified onto
the same occurrenceId/revision identity. A bundle's resolved placement is also now persisted
for display, at `users/{userId}/intraday_bundle_placements/{date}` -- a separate sibling
document, not a `recommendationAudit.externalPlan` field, since that document's own
rule-evaluation budget was re-verified insufficient even after #468's reduction closed #435.
H5 block intent and controlled progression is accepted in
[ADR-0037](../adr/0037-block-intent-and-controlled-progression.md) and is **In progress**:
H5a intent contracts and canonical replay (`engine/blockIntent.ts`,
`engine/blockIntentReplay.ts`), H5b report-only progression review
(`engine/progressionReview.ts`), and H5c confirmed bounded revisions are all delivered per
[the progression-claim design](./h5c-progression-claim-design.md) -- `intentBlockService.ts`
(persistence, built from scratch since no authoring boundary existed to adapt),
`progressionReviewInputService.ts` (real evidence assembly), `progressionClaimService.ts`
(the athlete-scoped singleton claim/confirmation transaction), and an athlete-facing
authoring + review UI (`ProgressionBlockEditor.tsx`/`ProgressionReviewPanel.tsx`, mounted in
`TrainingSettings.tsx`). A confirmed progression revision is now wired into live selection
(`engine/confirmedProgressionOverrides.ts`, `POLICY_VERSION`
`2026-09-progression-confirmed-selection-coverage-v1`) for all 7 `ObjectiveKey`s when bound
to an exact supported coverage role. The three baseline evergreen roles remain the only
roles used to create plan-less weekly dose demand; event/taper roles are selection targets
only. See
[the cycling hybrid evaluation plan](./cycling-primary-hybrid-evaluation.md)'s H5 section.
Cumulative `external-plan@5` D-SCHEMA is now also delivered (`sessions/externalPlanV5.ts`,
`services/externalPlanV5ActivationService.ts`): an optional plan-level `intentBlocks` field
with relative `{week, day}` boundaries, validated by delegating to the already-exported
`validatePlanIntentBlocks`/`validateIntentBlock` and materialized into real `IntentBlock`s via
`intentBlockService.save()` after a successful import -- see the H5 section for exactly what
this does and deliberately does not cover.
H4's same-day canonical performed-fact boundary is verified;
H5 runtime uses validated intent mappings and linked response evidence. H5
delivers intent authoring, report-only review, confirmed bounded revisions, and exact-role
selection coverage. The work
does not replace the reviewed active persona-judge baseline. The
[implementation handoff](./cycling-primary-hybrid-implementation-handoff.md) supplies
work orders for H2/H2b/H3/H3-rest and the H5 sequence; **its H4 work order is superseded**
by the bundle-launch plan linked above.

These implement the way forward in
[`docs/analysis/2026-08-08-architecture-review.md`](../analysis/2026-08-08-architecture-review.md)
§7.5. Finding IDs (`F1`, `F16`, …) refer to that document.

Phases 0–8 are **implemented**; Phase 9.0 is **Superseded** by ADR-0052 D-EVAL (its
9.0.1 operational precondition closed 2026-08-27, and its app-vs-AI comparison block is
replaced by D-EVAL), and Phase 9 is **Archived** (parked under ADR-0052, #637 closed
2026-10-25; selector stays off).
Among capability plans, Garmin per-activity telemetry (G) and Mobile UX/UI (UX) are
**implemented**; Strength session logging (S) is **Implemented (logging & overload history
active)** with manual strength load costing **Archived** (parked under ADR-0052, #649 closed
2026-10-25) and overload history surfaced in Detailed Data and Sessions; Multidomain sessions (M) is **In progress** with M0–M5.3
complete; Performance outcome validation (OV) is **In progress** with the engineering
stack through OV6.1 merged; Health anomaly alerting (HA) has Tier 1 **`visible-v1` +
`illness_anomaly` D-FLAG live** (`#162`, `#165`/`#166`, `#171`/`#173`, `#174`, and the
2026-11-15 HA7 two-tier release decision) while Tier 2 (`tighten-v1` / HA9) remains
gated on prospective outcome evidence.
Physiological identity passport & measurement trust (PI) is **In progress**:
PI0–PI7 are implemented (the pairing/lineage/passport/evaluator/pre-baseline gate engine
layer, persistence, and the suspicious-night review UI); PI8's historical replay has been run
against real history (68.3% `leaveOneOut` automatic USER coverage on 41 real nights, see
[the evidence doc](../analysis/2026-08-28-identity-passport-replay-evidence.md)) with prospective
label collection still not started; PI9's fusion migration is additive and
its production activation decision is explicitly not made; PI10's architecture docs are
written, its telemetry deferred to activation. Activity HR measurement fidelity (HRF) is
**In progress**: HRF0–HRF7 are complete as an additive/shadow stack; HRF8 replay plus
independent paired-reference evidence remains the ship/no-ship gate, and production authority
still requires a separate activation decision. Training occurrence reconciliation (TO) is **in
progress**: ADR-0034's canonical `PerformedTrainingOccurrence` domain, gated Activities read
model, durable performed-rest timing, history shadow diff, and FIT workout-identity decoding
all shipped in
[PR #324](https://github.com/Szczepanov/adaptive-training-recommender/pull/324), merged
2026-09-02. Every surface landed shadow-mode or flag-gated off by default, per the same
evidence-first discipline as D-MPOLICY; weekly coverage credit has since been cut over to
canonical occurrence facts in
[PR #331](https://github.com/Szczepanov/adaptive-training-recommender/pull/331), so
`trainingIntent.ts` reads canonical facts in the live path while TO2's Activities read
model remains flag-gated off by default (the frontend deploy forwards the
`VITE_TRAINING_OCCURRENCE_ACTIVITIES_POLICY` repository secret; `canonical-v1` enables it).

For Multidomain delivery, the 2026-08-19 evidence-first cutline chain from
[`2026-08-19-product-scope-cutline-review.md`](../analysis/2026-08-19-product-scope-cutline-review.md),
`M3.7 → bounded M3.8 → M4.3 → M5.1 → M5.2`, is complete, and M5.3 (the report-first
outcome/override evidence summary that chain unlocked) landed 2026-08-20. M6 remains a
usage-triggered capability family. The repeated-standardized-testing trigger originally
recorded under M7 fired on 2026-08-21, and **implementation/status ownership transferred to
OV**. Former M7.1–M7.4 are no longer actionable M items; the M plan keeps only the historical
mapping. M8 may consume independently justified M6/OV evidence but cannot create scope for it.
M9 remains behind its own named triggers.

OV is therefore the sole status board for repeated testing/progress. Its evidence/reporting
engineering path through `OV6.1` is merged via #154, #155, #163, #164 and #169. The next
value-bearing work is operational OV7 on the real event/block timeline. PR #631 delivered the
event-aware capture infrastructure; `OV7.1` remains open until a real event outcome is captured
and included in a block report. `OV4.4` remains gated
on real close-spaced repeat trials, and `OV6.2` remains usage-triggered until repeated report
use proves a product/UI question. None of the merged OV evidence modules has recommendation
selection authority.

HA is the canonical plan for physiological-anomaly/possible-illness evidence. HA-A/#162
landed the policy contract plus optional check-in context; #166/#165 and follow-up
fixes put the anomaly-grade feature mapping, pure evaluator, explanations, persistence,
episode continuity and composition boundary on `main`. HA-D/#171 landed HA5 shadow
observability/replay on `main` on 2026-08-21, and HA6.1–HA6.3 prospective outcome labels
merged via PR #174. On 2026-11-15, [the HA7 visible early-warning release decision](../analysis/2026-11-15-ha7-visible-early-warning-release-decision.md)
separated Tier 1 non-diagnostic visibility (`visible-v1` + advisory `illness_anomaly` D-FLAG,
gated on Stage A–C personal baseline readiness rather than `>= 5` prior illness episodes) from
Tier 2 autonomous training restriction (`tighten-v1`), unlocking `visible-v1`, `HealthAnomalyCard`
on `Home`, Stage B `computeActivityMatchedExpectations`, Stage C `summarizePersonalOutcomeCalibration`,
and live `illness_anomaly` D-FLAG capture/strip/export, while keeping `'tighten-v1'` inactive and
clamped to `'visible-v1'` pending HA9 validation.

The Phase 0–5 task boards are historical implementation records; the
[follow-up analysis](../analysis/2026-08-09-phase-0-5-completion-review.md) records
which original findings are fully closed and which remain ongoing work.

`Status` is a single plan-level lifecycle value from the table above. Because a plan can
be part-startable, **which work items are unblocked is a separate column** — `Ready` at
the plan level would otherwise have to mean "some of it", which is how the earlier
all-`Ready` table became unusable.

| # | Plan | Status | Startable items | Blocked by | Addresses |
|---|---|---|---|---|---|
| 0 | [Instrumentation & developer baseline](./phase-0-instrumentation.md) | **Implemented** | — | — | F11, F14, F15, part of F10 |
| 1 | [Live defects](./phase-1-live-defects.md) | **Implemented** | — | — | F1, F2, F6 |
| 2 | [Plan intent is the planning authority](./phase-2-plan-intent-authority.md) | **Implemented** | — | — | F16, F17, F9 |
| 3 | [One ranking path](./phase-3-single-ranking-path.md) | **Implemented** | — | — | F3, F4, F5 |
| 4 | [Objective credit V2](./phase-4-objective-credit-v2.md) | **Implemented** | — | — | F7, F8, F12 |
| 5 | [Sequence planning](./phase-5-sequence-planning.md) | **Implemented** | — | — | the cutover proper |
| 6 | [Evidence-driven calibration & operational assurance](./phase-6-evidence-and-operational-assurance.md) | **Implemented** | none | none | remaining F11, F12, F15 |
| 6.2c | [Recommendation quality & weekly coverage](./phase-6-2c-recommendation-quality-and-weekly-coverage.md) | **Implemented** | none | none | separates adaptation credit from weekly programming-role coverage; not an original review finding |
| 7A | [Weekly allocation & safe role reservations](./phase-7-weekly-allocation-and-role-reservations.md) | **Implemented** | none | none | resolves PR #17's healthy/fresh cycling role-coverage failure without recalibrating recovery |
| 7B | [Training intent, capacity & planning modes](./phase-7-training-intent-and-planning-modes.md) | **Implemented** | none | none | evidence-derived Evergreen dose packed into real capacity, while preserving structured and demand-derived event planning — not an original review finding |
| 8 | [Externally-planned mode](./phase-8-externally-planned-mode.md) | **Implemented** | — | — | imports an externally-authored plan and narrows the engine to per-session adjudication plus weekly critique — not an original review finding |
| 52 | [ADR-0052 user ledger & external-AI planning authority](../adr/0052-user-ledger-and-external-ai-planning-authority.md) | **In progress** | none — Phase 0 freeze (in effect), D-CI (#1143/#1146), Phase 1 extraction (#1144, complete through PR1-12 #1187: `ledger/` types, `derived/flags/`, `derived/baselines/`, `derived/training/`, `derived/exposure/`, `derived/assessments/`, and `derived/steps/`), D-EXPORT v1 (#1145), Phase 2 switch-off (#1167/#1254, ledger mode is the default), HA7 Tier 1 `visible-v1` + live `illness_anomaly` D-FLAG ([ADR-0054](../adr/0054-ha7-visible-early-warning-release-gate.md), `#1263`), Lane E Phases 1–4 + `#1269` (`movedFrom`) + `#1276`/`#1277` compact morning export + `#1279` (closing `#1261`), and pre-block sign-offs (`2026-11-22`) are shipped/completed. Next: run the qualifying D-EVAL block (≥ 4 weeks, legacy-engine setting off) | none for the qualifying D-EVAL block (owner pre-block sign-offs completed 2026-11-22; ready for 28 consecutive Warsaw dates with rollback off); Phase 3 needs an explicit D-EVAL **go** | the app records, derives, flags and executes; planning and recommendations move to an external AI; engine and its CI gates retire in gated phases |
| 52-EXP | [#1145 D-EXPORT v1 structured ledger export](./2026-10-25-issue-1145-ledger-export-v1.md) + [D-EVAL criteria](../analysis/2026-10-25-adr-0052-d-eval-criteria.md) | **Implemented** (design #1149, owner decisions #1150, pure builder #1155, service/UI #1159; subsequent extensions in 52-FLAGS, ADR-0054 `#1263`, `#1269`, and 52-AIX/`#1276`–`#1279`) | none — §3 6-protocol schedule (`90d`/`180d`), cited `literature_reference` CVs, Oct 19–25 & `[OD4]`/`[OD5]` baselines, and `OD9`–`OD10` (including live `illness_anomaly` in `C3`/`OD8`) confirmed by owner `2026-11-22` | none for v1 (`52-FLAGS` `#1181` and live `illness_anomaly` under [ADR-0054](../adr/0054-ha7-visible-early-warning-release-gate.md) `#1263` are shipped; `movedFrom` move-chain tracking landed in `#1269`, compact morning export refinements in `#1276`/`#1277`, and remaining `#1261` closure items in `#1279`); D−1 activity/ambient step derivation extracted in `#1187` remains `not_yet_supported` in export | canonical structured export (facts / derived / flags / user context / coaching history, explicit missingness, no engine opinions by default) and the pre-registered go/no-go criteria for retiring the engine |
| 52-FLAGS | [Recorded flags and derived export (#1153, #1165)](./2026-10-28-ledger-flags-and-derived-export.md) | **Implemented** (#1181, merged 2026-10-29; `illness_anomaly` unlocked 2026-11-15) | WI-1 immutable capture, WI-2 dated flag export, WI-3 baseline leaves and WI-4 contract/rules/browser verification implemented; `illness_anomaly` subsequently unlocked on 2026-11-15 via HA Tier 1 (`visible-v1`) | Client-closed dates remain explicitly unrecorded; HA9 (`tighten-v1`) remains gated | Auditable session-scoped flags and real baseline values in the user ledger JSON; engine remains frozen |
| 52-P2 | [#1167 ADR-0052 Phase 2 switch-off](./2026-11-12-issue-1167-adr-0052-phase-2-switch-off.md) | **Implemented** | none — P2-1…P2-8 shipped (#1241, #1247, #1251, #1246, #1248, #1249, #1250, #1254); ledger mode is the default. Next: the qualifying D-EVAL block (≥ 4 weeks, setting off) | none | Home, Plan and the week-ahead strip show imported sessions as authored with D-FLAGS; no `daily_recommendations` writes in ledger mode; D-TRAVEL prompt; v6 round-trip E2E; a default-off **Advanced: legacy engine recommendations** rollback setting |
| 52-AIX | [Ledger export content for external AI](./2026-11-14-ledger-export-ai-content.md) | **Implemented** (Phases 1–4 + `#1276`–`#1279` shipped: Phase 1 in `#1258`, Phase 2 in `#1260`, `#1261` pre-block gaps in `#1264`, Phase 4 in `#1265`, Phase 3A placement outcomes in `#1266`, Phase 3B swaps/omissions in `#1267`, Phase 3C drop/move reasons in `#1268`, `movedFrom` move-chain tracking in `#1269`, compact morning export refinements in `#1276`/`#1277`, and remaining `#1261` gaps closed in `#1279`) | none | none (Phase 2c incomplete-read rule confirmed by owner 2026-11-22) | Markdown session report (`completed_workout_v1` via History **Copy for AI** and Home **Copy session for AI**), compact today-first morning/planning ledger export with confirmed chat checkpoints, placement outcomes, override reasons, and additive export fields with zero recommendation authority |
| CA | [Coach access and automatic shift](./2027-01-01-coach-access-implementation.md) | **Implemented** | none. After release, the owner runs the two-account check in [coach onboarding](../ops/coach-onboarding.md) | none | an athlete grants a coach limited access; the coach sets up goals, maxes and plans; missed sessions move forward automatically |
| RP | [ADR-0038 recovery placement](./adr-0038-recovery-placement.md) | **Archived** | — | — | parked under ADR-0052 (#648 closed 2026-10-25): generated recovery placement is engine selection authority, which ADR-0052 retires. RP2 historical recovery facts remain usable as ledger facts |
| PG | [Strength, speed and power performance goals](./strength-speed-power-performance-goals.md) | **In progress** | none (PG0–PG4.5 first slice and PG5.1–PG5.2 are implemented; PG5.3–PG7 target-specific planning is parked under ADR-0052) | PG4.5.4 needs sufficient personal longitudinal evidence; PG6 waits on reviewed knowledge for the two catalog gaps PG5.2 confirmed; PG5.3–PG7 target-specific planning is parked under the ADR-0052 freeze; PG8/PG9 follow the plan's evidence/usage gates | **under the ADR-0052 freeze:** PG5.3–PG7 target-specific planning is engine selection work and is parked; typed goals and protocol-aware progress stay as ledger facts. Original scope: typed measurable strength/speed/power targets, protocol-aware progress, advisory feasibility, and later target-specific planning without using target values as dose |
| 9.0 | [Shadow mode & decision journal](./phase-9-0-shadow-mode-and-decision-journal.md) | **Superseded** by ADR-0052 D-EVAL | — | — | the app-vs-AI-loop comparison this block was meant to run is replaced by ADR-0052's pre-registered D-EVAL block. Original scope: | runs the app against the athlete's existing AI loop for one block and records the disagreements — the first evidence in this repository from a real athlete rather than a synthetic corpus |
| 9 | [Subjective baselines in readiness mode](./phase-9-subjective-baselines.md) | **Archived** | — | — | parked under ADR-0052 (#637 closed 2026-10-25): the 9.8 ship decision would grant readiness authority that ADR-0052 retires; the selector stays off. Original scope: | self-normalises subjective scores as a tighten-only drift term, measured behind a default-off selector before any ship decision — not an original review finding |
| AJ 5–6 | [AI judge calibration controls & reference audit](./ai-judge-phase-5-6-calibration-and-reference-audit.md) | **Implemented** | — | — | evaluates the offline LLM judge against frozen controls and compares compatible reference runs without changing production policy or the committed planner baseline |
| G | [Garmin per-activity telemetry](./garmin-activity-telemetry-ingestion.md) | **Implemented** | none | none | ingests per-activity power/HR time-in-zone, normalized power and lap averages; the measured zone-credit candidate remains off after an evidence-backed no-ship decision |
| HRF | [Activity heart-rate measurement fidelity](./activity-heart-rate-measurement-fidelity.md) | **In progress** | HRF8 | HRF8 replay/paired evidence remains required; HRF11 docs follow | **re-scoped under ADR-0052 (#638):** fidelity labels become export provenance (UNKNOWN vs UNRELIABLE); the per-use-case recommendation-authority decision (HRF9) and HRF10 priors are parked. Original scope: sensor/source-aware activity HR confidence, artifact diagnostics, per-use authority, and evidence-gated protection of HR-derived decisions |
| S | [Strength session logging](./strength-session-logging.md) | **Implemented** (logging & history); load costing archived | none | — | manual Strength load costing is engine cost authority, parked under ADR-0052 (#649 closed 2026-10-25); logged strength history is ledger data, and its integrity is tracked in #895. Original scope: closes the strength return path — per-set logging, self-calibrating 1RM, and measured strength load — not an original review finding |
| M | [Multidomain session authoring, execution & evidence](./multidomain-session-authoring-execution-and-evidence.md) | **In progress** | none startable (M8.1 done) | M6 still requires an explicit real-use trigger; repeated-testing implementation has transferred to OV and is not an M blocker/task; M8.2 needs real history and only independently justified M6/OV evidence if required; M8.3 needs sufficient measured-candidate evidence; M9 needs its own named triggers | **re-scoped under ADR-0052 (#639):** M8 selection candidates are parked; M6 (performed-entry card, exposure read model) and M9 (aliases, assisted import, device contracts) remain usage-triggered tracking work. Original scope: source-neutral authored sessions, safe mixed-dose execution and occurrence-linked response; specialized field work remains usage-triggered, while repeated testing/progress is owned by OV |
| CT | [Custom-template read integrity & lifecycle](./custom-template-read-integrity-and-lifecycle.md) | **Implemented** | — | — | repaired the persisted-definition read contract exposed by Preview and added revision-safe edit/duplicate/archive management |
| E2E | [CI browser E2E tests for core athlete journeys](./ci-browser-e2e-tests.md) | **Implemented** | — | — | adds Auth/Firestore-emulator browser coverage for sign-in, daily decision, session lifecycle, and duplicate session starts |
| HPI | [Concurrent test-harness port isolation](./2026-10-concurrent-test-harness-port-isolation.md) | **In progress** (P0–P3, P5, P6, P8 shipped) | none | — | leased per-run emulator/Vite ports, unique emulator project ids, no cross-worktree server reuse, and shipped harness commands (`harness:status`, `harness:reap`, `emulators:exec:e2e`, `emulators:exec:rules`, `preview:start`/`preview:stop`) for concurrent agent worktrees (P4 socket-churn work dropped after measurement; P7 skipped; same-worktree concurrent E2E still flaky) |
| WU | [Structured strength warm-ups](./structured-strength-warmups.md) | **Implemented** | — | — | adds explicit, executable, correctly logged warm-ups to every active catalog strength session; catalog-specific desktop/mobile visual coverage is verified |
| UX | [Mobile UX/UI redesign](./mobile_ux_implementation_plan.md) | **Implemented** | none | none | mobile-first daily decision flow, single-page rapid check-in, state-first Home layout, unblocked recommendation, 44px+ touch targets, and mobile layout tokens |
| UX-R | [Mobile UX remediation: interaction, overlays, and navigation](./2026-09-mobile-ux-remediation.md) | **Implemented** | none — owner real-device, keyboard and screen-reader checks passed (2026-11-13); #727–#729 and #734 closed | issues #727–#732 are implemented in the #734 sequence; frontend check, 18 browser E2E tests, and visual captures pass, with remaining evidence recorded in the plan | improves mobile interaction targets, overlays, structured sessions, and history-aware navigation without changing recommendation policy |
| OV | [Performance outcome validation & goal-progress loop](./performance-outcome-validation.md) | **In progress** | OV7.1 real event capture, then OV7.2–OV7.4; OV4.4/OV6.2 only when their triggers are met | OV7 follows the event/block timeline; OV4.4 needs close-spaced repeats; OV6.2 needs repeated report use; OV8 needs multiple prospective blocks | **re-scoped under ADR-0052 (#640):** real event/block outcome capture and reports (OV7) stay, because they are ledger facts and D-EVAL inputs; OV8 policy-version/outcome analysis is parked. Original scope: sole implementation/status owner of repeated testing/progress; OV7 capture infrastructure merged in #631, with production selection authority still explicitly excluded |
| HA | [Health anomaly and possible-illness alerting](./health-anomaly-and-illness-risk-alerting.md) | **In progress (`visible-v1` live; `tighten-v1` gated)** | Tier 1 (`visible-v1`, Stage A–C, HA6–HA8, `illness_anomaly` D-FLAG) shipped per [2026-11-15 HA7 release decision](../analysis/2026-11-15-ha7-visible-early-warning-release-decision.md); HA9 (`tighten-v1`) outcome accumulation & HA9-R3 evidence collection | HA9 (`tighten-v1` automatic training restriction) needs `>= 90` visible days + `>= 3` outcome-labelled episodes and ADR-0052 review | **re-scoped under ADR-0052 (#641) and 2026-11-15 HA7 two-tier redesign:** Tier 1 unlocks non-diagnostic `visible-v1` early warnings (`HealthAnomalyCard`, 3-level `EarlyResponseProtocol`, Stage B activity matching, Stage C causal calibration) and live advisory `illness_anomaly` D-FLAG (no veto); `'tighten-v1'` stays clamped to `'visible-v1'`. HA0–HA5 (`#171`), HA6.1–HA6.3 (`#174`), HA9-R0–R2 ([respiration-elevation training tightening](./respiration-elevation-training-tightening.md), PR #306) on `main`; HA9-R3 continues shadow evidence collection |
| SV | [Scientific validation & closed feedback loop](./scientific-validation-and-feedback-loop.md) | **Archived** | — | — | parked under ADR-0052 (#642 closed 2026-10-25): SV6 calibrates engine policy, which ADR-0052 retires; whether the new loop helps is judged by D-EVAL instead. Original scope: evaluates signal marginal information value, window stability, collinearity, closed-loop telemetry, and counterfactual regret |
| MS | [Multisource health & recovery ingestion](./multisource-health-and-recovery-ingestion.md) | **Archived** (personal-use Testing Mode; #643 closed 2026-11-22) | — | — | **archived `2026-11-22` (`#643` closed as not planned):** owner keeps Google Health OAuth in personal-use Testing Mode (no Google Restricted Scope App Verification / CASA pursued), and per-metric fusion stays parked under ADR-0052. Original scope: source-aware observation contract, Google Health ingestion, Eight Sleep export probing, and evidence-gated fusion (ADR-0027); MS0–MS16, MS18, MS19 done |
| PI | [Physiological identity passport & measurement trust](./physiological-identity-passport-and-measurement-trust.md) | **In progress** | PI8 prospective label accumulation | PI9's activation decision needs prospective label evidence that doesn't yet exist; PI10's telemetry additionally needs an analytics pipeline this application does not have | **re-scoped under ADR-0052 (#644):** identity attribution is ledger data integrity ("is this night mine?"); PI9 promotion now gates the extracted baselines and flags, not recommendations. Original scope: provider-neutral identity-attribution/measurement-trust layer (ADR-0028) between shared-source observations and baseline/fusion logic; PI0-PI7 implemented, PI8/PI9/PI10 partial |
| ES | [Direct Eight Sleep recovery ingestion](./eight-sleep-direct-recovery-ingestion.md) | **Archived** (default-off; #645 closed 2026-11-22) | — | — | **archived `2026-11-22` (`#645` closed as not planned):** ES0–ES9 direct connector (`EIGHT_SLEEP_DIRECT_ENABLED=false`), daily backfill, and transport-comparison CLI remain intact and default-off; reopenable if Eight Sleep is later wanted as a labelled ledger/export source. Original scope: owned direct read-only recovery connector for Eight Sleep (ADR-0030); ES8's real-account probe ran 2026-08-28; ES9 has a full year (314 nights) of real Garmin-vs-Eight-Sleep-Direct evidence, see [analysis](../analysis/2026-08-28-garmin-eight-sleep-cross-device-agreement.md) |
| TO | [Training occurrence reconciliation & structured strength unification](./training-occurrence-reconciliation-and-strength-session-unification.md) | **In progress** | none startable — canonical performed occurrences ([PR #324](https://github.com/Szczepanov/adaptive-training-recommender/pull/324)), narrow weekly coverage ([PR #331](https://github.com/Szczepanov/adaptive-training-recommender/pull/331)), TO4/TO5 offline evidence (#646 / [PR #853](https://github.com/Szczepanov/adaptive-training-recommender/pull/853)), historical occurrence backfill ([PR #877](https://github.com/Szczepanov/adaptive-training-recommender/pull/877)), non-catalog shadow derivation ([PR #882](https://github.com/Szczepanov/adaptive-training-recommender/pull/882)), verified legacy-manual metadata ([PR #883](https://github.com/Szczepanov/adaptive-training-recommender/pull/883)), and prospective captured-context hydration (`#961` / `#1004`) are merged; `#872` TO4 counterfactual replay is closed/parked under ADR-0052 ([2026-09-28-issue-872-to4-historical-counterfactual-replay.md](./2026-09-28-issue-872-to4-historical-counterfactual-replay.md), [prospective provenance follow-up](./2026-09-28-prospective-decision-context-provenance.md)) | **TO4 counterfactual replay is parked under ADR-0052 (#872 closed 2026-10-25):** it validates engine history authority, which ADR-0052 retires. Canonical performed occurrences, backfill and TO5 diagnostics remain ledger work. Former gate: TO4 broad-history activation remains blocked until #872 can replay real per-date non-history context with zero unresolved/not-replayable dates, the remaining evidence/adjudication gates are reviewed, and ADR-0034 provider-lifecycle activation prerequisites are closed or explicitly reclassified; TO5 is a separate surface and remains diagnostic until Adaptive has a comparable FIT identity | canonical `PerformedTrainingOccurrence` remains distinct from `SessionOccurrence` planning authority; PR #331 narrow performed facts are live, while legacy completed-training events remain broad fatigue/dose/objective authority; TO2 Activities is config-gated; TO5 FIT identity is diagnostic-only; evidence workflow is in [`ops/training-occurrence-evidence.md`](../ops/training-occurrence-evidence.md) |
| #814 | [Comparable-session training-response completion](./2026-09-28-issue-814-training-response-completion.md) | **Implemented** | PR #917 merged to `main` at `16cc10c`; #814 was closed after its acceptance surface and evidence boundaries were reconciled | none for #814; deterministic Adaptive step-to-segment alignment and controlled running pace–HR remain deferred until separate evidence contracts exist | canonical structured-only strength and next-morning evidence render from `TrainingResponseSessionEvidence` without synthetic Garmin activities; ambiguous/partial provider evidence fails closed; unsupported `reconciled_workout_step` values are rejected at hydration; running pace–HR remains unwired; response features stay display-only with no recommendation authority |
| #895 | [Structured execution as the canonical lossless training record](./2026-09-29-issue-895-structured-execution-diary.md) | **Implemented** (#895 closed 2026-11-14) | none; the legacy history/fatigue/microcycle migration is parked under ADR-0052 (#872) | atomic SDK diary, tombstones/undo, race-safe terminal winner, exact/degraded pinned resume, transactional source enrichment with real arrival-order convergence proofs, and named failure-state diagnostics with a bounded export (Garmin detail-fetch status is persisted per activity by #1051; records with no stored status stay `not_observable`); per-consumer double-count inventory and proofs for the migrated consumers (coverage, brief table, response summary, daily ledger; history and fatigue labeled legacy); WP7 adds diary write-authority and structured-identity guards plus an acceptance ledger; criterion 12 is proven in emulator/browser (Python daily sync never writes occurrences, explicit backfill is create-only, UI click wiring unit-covered, and `activities-manual-reconciliation.pw.ts` proves link/unlink survive a re-sweep through the real UI) and the owner's real-device, Garmin re-sync and cold-offline checks (#897) passed before #1254 (2026-11-13); remaining closure items are in the plan | lossless offline-capable diary with idempotent retry, lifecycle/resume guarantees, ordering convergence and named failure states; no policy authority |
| SH | [Strength session HR per set and per rest](./strength-session-hr-alignment.md) | **Draft** | SH4 (pure alignment against a fixture series) | D1 needs an ADR-0026 amendment before SH2/SH3 persist any HR series | display-only per-set HR and rest HR recovery on the linked Completed Workout card; no decision authority |
| SEP | [Safety evidence pack — subjective readiness, injury/pain](./2026-08-31-safety-evidence-pack-subjective-readiness-injury-pain.md) | **Implemented** | none | none | P0 evidence/policy migration for the four previously-unresolved high-safety Sports Knowledge Registry families (`readiness.subjective_mode_thresholds`, `injury.tissue_response_severity`, `injury.region_restriction_mapping`, `injury.pain_envelope_mapping`); SEP-A (PR #317), SEP-B (PR #318), and SEP-C1–C4 (PR #319, #320) are all merged to `main` — clinical envelope decoupling, running-restriction contextualization, tissue-response latency, and a fail-closed clinical-escalation protocol are live; see the [SEP-B execution plan](./2026-09-01-safety-evidence-pack-injury-pain-sep-b.md) for reconciled behavior detail |
| SKR | [Sports Knowledge Registry](./sports-knowledge-registry-follow-up.md) | **In progress (SKR1–SKR5 complete; SKR6 planned)** | none | SKR6 waits until the registry creates enough demand | ADR-0033 versioned claim registry, persisted recommendation lineage (SKR1), engine knowledge coverage inventory (SKR2), heuristic policy migrations & catalog recovery audit (SKR3), identity-scoped athlete-specific evidence boundary with safety monotonicity (SKR4), and deterministic freshness governance/reporting with no per-claim data migration (SKR5) |
| BC | [Body-composition and fueling observations](./body-composition-and-fueling-observations.md) | **Implemented (BC0–BC4; BC5 skipped)** | none | none | protocol-aware tape measurements, provider-first body mass, optional hunger 1–10 check-in, and retrospective trends in Data with zero recommendation authority; two known open items (both-sides-in-one-session limb entry, no dedicated DST-boundary test for this feature's trend windows) are noted in the plan's completion summary |
| NTA | [Previous-day calorie tracking scoring](./previous-day-calorie-tracking-scoring.md) | **Implemented** (#710 merged) | none | none | optional D-1 behavioral logging-quality context, strict missing-vs-zero semantics, validated retrospective D+1 reads, and full-day-fast contradiction visibility; ADR-0042 recommendation authority remains zero |
| SAW | [Server-authoritative anthropometry writes](./anthropometry-server-authoritative-writes.md) | **Implemented** | — | — | implementation landed in #572 and the 2026-09-17 production release verified CI, backend/index/rules/Hosting deployment, and the Hosting → anthropometry rewrite smoke check; owner reads remain direct and recommendation authority remains zero |
| TC | [Time-capped cycling specificity (#744)](./2026-09-24-issue-744-time-capped-cycling-specificity.md) | **In review (TC1–TC5 complete; deterministic TC6 complete)** | externally scored plan/persona judge baselines await a comparable reviewed run | external scoring, not a code blocker | on a time-capped train day, trims the authored Easy Endurance prescription to the cap instead of swapping in the readiness easier dose; the 35-minute cycling persona has 8 rides and 1 walk in 14 days; follow-ups [#756](https://github.com/Szczepanov/adaptive-training-recommender/issues/756), [#757](https://github.com/Szczepanov/adaptive-training-recommender/issues/757), [#758](https://github.com/Szczepanov/adaptive-training-recommender/issues/758) |
| AF | [Athlete-relative aerobic-volume coverage floor (#757)](./2026-09-24-issue-757-athlete-relative-aerobic-floor.md) | **In review (AF1–AF5 complete)** | reviewed baseline refresh (AF6) | review of the simulation/persona diffs, not a code blocker | exact weekly `aerobic_volume` coverage requires one athlete-level floor, max(catalog minimum, round-5(0.75 × median 28-day full-dose aerobic session)) with ≥4 sessions, else the catalog minimum; an unreachable floor keeps the aerobic role planned and reports an explicit packing shortfall; partial coverage credit (ledger convergence) is deferred |
| #806 | [Evidence-backed weekly aerobic dose envelope](./2026-09-26-issue-806-weekly-aerobic-dose.md) | **In review** | `make verify`, simulation/persona gates and independent diff review | deterministic gates and review, not a design decision | ADR-0045: 28-day history-derived easy-aerobic weekly envelope with 150/150/300 health fallback, no intensity equivalence, co-required-floor preservation during athlete-relative expansion, and a conditional exact long aerobic anchor; distinct from #757's single-session coverage floor |
| #805 | [Periodic multidirectional and skill exposure](./2026-09-27-issue-805-periodic-multidirectional-skill-exposure.md) | **Implemented** | none | #805 closed by PR #855; athlete-facing diagnostics/context export completed in #856. Separate follow-ups #858 (simulation duration fidelity) and #859 (#804 horizon-wide spacing) remain independently tracked | default-off, sport-agnostic capability maintenance with a fixed 14-day product guardrail on the single #804 mechanical support occurrence (support-tier minimum while a capability is owed), date-aware placement and exact-identity consent, exact per-variant credit, hard unavailable-modality precedence and ADR-0044 blocked/suspended/unknown diagnostics |
| #813 | [Stressor and physical-capability exposure ledgers](./2026-10-issue-813-exposure-ledgers.md) | **Implemented** | none | none (#806 and taper/event suppression parked under ADR-0052 `#962`) | read-only stressor and capability ledgers in the planning/diagnostic Context Brief; #802/#804/#805 capabilities consume their canonical credit helpers; #803 unilateral confirmed only from logged unilateral working sets (including `distance` entries with `meters > 0`, Context Brief contract v9); step-level `degradedComposition` on swaps stays intentionally unread by the brief; long-aerobic-anchor and hamstring/calf/grip stay explicit `unknown`; no `POLICY_VERSION` change |
| #859 | [Date-scoped #804 consecutive-day mechanical spacing](./2026-09-28-issue-859-date-scoped-mechanical-spacing.md) | **Implemented** (#887 merged) | none | none | #804 stage/tissue verdict remains horizon-wide while exact mechanical adjacency is enforced per projected date only when active `mechanical_exposure` exists; non-#804 running is unchanged; knowledge lineage and `POLICY_VERSION` are aligned |
| #953 | [Rejected `daily_recommendations` writes](./2026-10-01-issue-953-recommendation-write-rejections.md) | **Implemented** | none | none | resolves three independent write defects masked by the 1000-expressions error: D1 catalog fingerprint pairing, D2 update expression-budget headroom, and D3 wholesale audit replacement avoiding stale merge corruption |
| CF | [Constraint-aware stimulus fulfilment](./constraint-aware-stimulus-fulfilment.md) | **In progress** | CF1–CF8 remain gated by their canonical work-package dependencies | ADR-0044 accepted; #801–#806 canonical models per work package | shared residual-fulfilment layer, microdose/module contract and bounded automatic secondary-window packing without duplicating exact coverage, objective credit, load or intraday ledgers |

### Historical companion documents

These are historical records. They record slices, reviews, handover notes, or pre-implementation
decisions whose delivery status is owned elsewhere (the status-board row or ADR named in
each line). They are indexed here so the plan inventory stays complete; none of them is
an independent task board.

**Training occurrence (status owner: the TO row above; domain: ADR-0034):**

- [PR 1 scope](./training-occurrence-pr1-scope.md) — historical implementation slice, delivered in PR #324.
- [Implementation checklist](./training-occurrence-implementation-checklist.md) — historical checklist; PR #324 delivered the scoped implementation.
- [Open questions](./training-occurrence-open-questions.md) — historical pre-implementation decisions, resolved or superseded by ADR-0034 and PR #324.
- [Review checklist](./training-occurrence-review-checklist.md) — historical pre-PR324 review checklist; unchecked boxes are review history, not live work.
- [Reviewer focus notes](./training-occurrence-review-notes.md) — historical review aid, superseded for delivery status by ADR-0034 and PR #324.
- [PR #324 hardening review](./training-occurrence-pr324-hardening-review.md) — post-implementation correctness review separating fixed defects from deliberate rollout gates.
- [PR #324 second-pass review](./training-occurrence-pr324-second-pass-review.md) — second independent pass on transaction read sets, merge determinism, and timezone hydration.
- [Architecture summary](./training-occurrence-summary.md) — historical architecture summary; not an independent plan or task board.
- [Canonical strength occurrence cutover](./strength-recommendation-canonical-occurrence-cutover-plan.md) — **Superseded** by the TO plan and its README row; PR 1–3 history retained.

**Issue #458 diagnostics (status owner: the sequencing work merged in PR #464):**

- [Sequencing and ranking diagnostics](./issue-458-sequencing-and-ranking-diagnostics.md) — **Implemented** 2026-09-08, merged in PR #464.
- [Review follow-up](./issue-458-review-followup.md) — final-review errata and implementation addendum to the diagnostics above.

**H4 intraday handover/analysis (status owner: the H4 narrative in Current plans):**

- [D-AUDIT analysis](./h4-daudit-analysis.md) — analysis only; no code changes in its commit.
- [D-REASSESS analysis](./h4-dreassess-analysis.md) — analysis only; no code changes in its commit.
- [Execution-binding pipeline](./h4-external-plan-execution-binding-pipeline.md) — PR 1 implemented in PR #440, PR 2 in PR #445.
- [PR 3 Phase 3 handover](./h4-434-pr3-phase3-handover.md) — **Superseded**; Phase 3 is delivered.

**Ledger export content for external AI (status owner: the 52-AIX row above):**

- [Phase 1 session report implementation plan](./2026-11-14-ledger-export-ai-content-phase1-plan.md) — **Implemented** in `#1258`.
- [Phase 2 compact morning update implementation plan](./2026-11-14-ledger-export-ai-content-phase2-plan.md) — **Implemented** in `#1260`.

**Other historical slices/logs (status owner is the cited plan/README row; no independent live work):**

- [SKR3 completion](./2026-09-02-skr3-completion-plan.md) — **Implemented**; remaining training-policy migration is complete.
- [SKR4 athlete-evidence boundary](./2026-09-02-skr4-athlete-evidence-boundary.md) — foundation implemented; production persistence/composition and outcome calibration deferred.
- [Health anomaly causality cleanup](./health-anomaly-causality-cleanup.md) — **Implemented** on PR #181 (stacked follow-up to PR #179).
- [H5c PR #517 review hardening](./h5c-pr517-review-hardening.md) — implemented review follow-up; the write-once review-snapshot boundary remains future work.
- [Daily context brief window](./daily-context-brief-window.md) — shipped; W1–W6 implemented in one PR.
- [Nutrition ingestion](./nutrition-ingestion.md) — completed.
- [Persona coverage expansion](./persona-coverage-expansion.md) — **Implemented**.
- [Allergy and cause-aware symptom reporting](./allergy-and-cause-aware-symptom-reporting.md) — implemented.
- [Real Google Health ingestion log](./2026-08-27-real-google-health-ingestion.md) — verification and fix log, in progress at the time of writing.


Rows G, HRF, S, M, CT, WU, UX, UX-R, OV, HA, SV, MS, PI, ES, TO, SEP, SKR, BC, NTA, SAW, TC, AF, CF, RP, and PG are **not phases**. They are capability/surface plans whose work items are
prefixed `G*`, `HRF*`, `S*`, `M*`, `CT*`, `WU*`, `UX*`, `UX-R*`, `OV*`, `HA*`, `SV*`, `MS*`, `PI*`, `ES*`, `TO*`, `SEP-*`, `SKR*`, `BC*`, `SAW*`, `TC*`, `AF*`, `CF*`, `RP*`, and `PG*` precisely so they cannot be mistaken for the `Phase 0`–`9`
sequence; the `#` column carries that prefix rather than a phase number. For capability plans, an item
with satisfied dependencies but an unmet usage trigger is **not** listed as startable. A transferred
historical item (former M7) is likewise not listed under its old plan; only the canonical owner tracks it.

Phases 0–8 are implemented. Phase 6 delivered explicit scenario evidence, calibration
traces, coverage visibility, a verified repository-owned local Firestore-rules deployment
and rollback procedure, and an evidence-backed decision to retain production fatigue
fusion. [Phase 7A](./phase-7-weekly-allocation-and-role-reservations.md) implemented the
explicit allocation/reservation contract that resolved the historical greedy role-loss and
recovery-share interaction; the affected cycling scenarios now match the reviewed baseline.
The Phase 5.1 beam-search prototype remains measured but non-production; the live planner
stays greedy until ADR-0015 is revisited.

---

## Decision register

Choices resolved when the plans were approved. Each is argued at the linked location;
this table exists so none of them has to be rediscovered by reading six documents.

| ID | Decision | Where | One-line reason |
|---|---|---|---|
| **D-INJ** | Structured `InjuryConstraint[]` (Option B), not consolidation onto guardrails (Option A) | [1.1](./phase-1-live-defects.md#two-options-and-the-decision) | Guardrails cannot express a modality exclusion, cannot expire, and Phase 5.4 needs the schema anyway |
| **D-KWD** | The keyword matcher is legacy last-resort only; recognised Garmin sessions get an inferred vector | [1.2](./phase-1-live-defects.md) | Routing to it trades a false negative for double credit on one ride |
| **D-GATE** | Coaching invariants gate CI; the simulation snapshot is a non-blocking semantic diff | [0.1](./phase-0-instrumentation.md) | A byte-exact gate would freeze today's known-bad behaviour and make every improvement look like a regression |
| **D-PHASE** | `EventPlanPhase` is the canonical phase vocabulary; `PhaseWeights.phaseName` becomes a derived label | [2.1 D1](./phase-2-plan-intent-authority.md) | It is what a coach actually names, and it can express `travel`, which days-to-event structurally cannot |
| **D-INT** | `intensityScale` gets a consumer (`PlannedDose.intensity`), it is not deleted | [2.1 D2](./phase-2-plan-intent-authority.md) | Taper is volume down / intensity held; collapsing both into one scalar is why taper has to be reconstructed elsewhere |
| **D-LEX** | Lexicographic priority ordering replaces multiplicative composition | [3.2](./phase-3-single-ranking-path.md) | F3 is the proof: two reasonable multipliers composed into a policy nobody chose |
| **D-TIER** | Build the next-day tier selector; do not settle for a `yellow` default | [3.4](./phase-3-single-ranking-path.md) | All three branches are already computed and paid for; only the control is missing |
| **D-AXES** | Delete the `*0.8` / `*0.7` stimulus derivations; templates declare the axes | [4.2](./phase-4-objective-credit-v2.md) | No citation can justify a repository-wide fixed ratio between per-session properties |
| **D-FUSE** | Fatigue fusion is *measured before chosen*, not prescribed now | [4.3](./phase-4-objective-credit-v2.md) | Prescribing a formula here would repeat exactly the uncited-constant practice F11 criticises |
| **D-BEAM** | Beam search is approved to be **built and measured**, not to be shipped regardless of result | [5 increment order](./phase-5-sequence-planning.md) | Whether it beats greedy is empirical; "it didn't" is a valid, useful outcome |
| **D-LIFE** | Recommendations become append-only revisions; decision fields immutable *per revision* | [1.3](./phase-1-live-defects.md) | Same-day recomputation is a real second decision; naive field-pinning would reject it and leave the audit contradicting the UI |
| **D-RECOV** | `EventPlanPhase` gains a canonical `recovery` member | [2.1 D1](./phase-2-plan-intent-authority.md) | Mapping `Post-Event Recovery → build` would make fitness-developing objectives eligible during recovery |
| **D-SUBJHIST** | `throughDateExclusive = D`; today's check-in never enters today's own baseline | [ADR-0020](../adr/0020-subjective-baselines-in-readiness-mode.md) | Today's values already enter `overallFatigueScore` at full weight; including them in the baseline would double-count the same measurement |
| **D-SUBJDRIFT** | The subjective term measures persistent adverse recent-vs-long prior history, never an acute today-vs-baseline term | [ADR-0020](../adr/0020-subjective-baselines-in-readiness-mode.md) | Today's reading already enters unnormalised; an acute term would double-count the noisiest input |
| **D-SUBJADD** | A separate `subjectiveDrift` contribution, not a modification of `objectiveStrain` | [ADR-0020](../adr/0020-subjective-baselines-in-readiness-mode.md) | Keeps `DecisionScoreTelemetry`'s components independently readable and reconciling to the total |
| **D-SUBJFLOOR** | Absolute subjective thresholds stay as hard floors; drift may only escalate | [ADR-0020](../adr/0020-subjective-baselines-in-readiness-mode.md) | A chronically elevated soreness baseline must never read as "normal, proceed" |
| **D-SUBJCOV** | Recent-state and long-reference coverage are tracked and required separately | [ADR-0020](../adr/0020-subjective-baselines-in-readiness-mode.md) | Ten observations bunched early in a 28-day window can satisfy one combined count while saying nothing about the recent state the term measures |
| **D-SUBJEST** | Estimator details (windows, scaling, variability floor/cap, weights) are versioned policy, not ADR invariants | [ADR-0020](../adr/0020-subjective-baselines-in-readiness-mode.md) | Same discipline as D-FUSE; Phase 9.6 must report sensitivity rather than presenting one setting as physiological fact |
| **D-SUBJPURE** | Baselines arrive precomputed; the readiness evaluator stays pure and synchronous | [ADR-0020](../adr/0020-subjective-baselines-in-readiness-mode.md) | Objective baselines already arrive as data on the snapshot; subjective should not be the one that needs a history provider |
| **D-SUBJANCHOR** | Never show the subjective baseline before a check-in is submitted | [ADR-0020](../adr/0020-subjective-baselines-in-readiness-mode.md) | `initialSubmittedAt`/`editedAfterWearableReveal` already record that pre-submission context contaminates a check-in |
| **D-SUBJCAL** | Coefficients and the estimator come from evidence; synthetic scenarios alone cannot authorize shipping | [ADR-0020](../adr/0020-subjective-baselines-in-readiness-mode.md) | Same discipline as D-FUSE, extended: a synthetic-only result is not sufficient prospective evidence |
| **D-SUBJAUDIT** | Persist compact normalized drift provenance only when it can affect a decision | [ADR-0020](../adr/0020-subjective-baselines-in-readiness-mode.md) | An audited decision that depended on prior history is not reproducible without recording which policy and how many days it rested on |
| **D-GAUGE** | Set intensity persists as a tagged gauge (`rir`, `rpe_rts`, `velocity_loss`, `technical`); no conversion on write, conversion allowed on read | [ADR-0021](../adr/0021-strength-session-logging-and-intensity-gauges.md) | RPE and RIR are one scale inverted, but power work is quality-limited rather than failure-limited; a bare number makes the two indistinguishable and corrupts 1RM estimation |
| **D-SETLOG** | The raw per-set log is the source of truth; every derivation is recomputable from it and none is written back into it | [ADR-0021](../adr/0021-strength-session-logging-and-intensity-gauges.md) | ADR-0005's rebuild philosophy applied to athlete-entered data: a changed formula must be a recomputation, not a data-loss event |
| **D-1RMSRC** | A derived 1RM joins `targetSources` as its own rung and never overwrites `manual` or `coach` | [ADR-0021](../adr/0021-strength-session-logging-and-intensity-gauges.md) | `targetSources` exists precisely to stop an automated value replacing a human-set one; writing blind reintroduces that bug from a new direction |
| **D-STRCOST** | Strength load reaches the engine only after measurement; built default-off, coefficients from evidence | [ADR-0021](../adr/0021-strength-session-logging-and-intensity-gauges.md) | Same discipline as D-FUSE and D-SUBJCAL; a tonnage→fatigue coefficient asserted in an ADR is the uncited-constant practice F11 criticised |
| **D-DETAIL-GATE** | Detail ingestion is default-off, limited to non-easy power-bearing activities in the target-date daily pass, and never runs in lookback/backfill/rebuild | [ADR-0005 amendment](../adr/0005-raw-archive-store-and-rebuild-pipeline.md#2026-08-17-amendment-bounded-per-activity-detail-ingestion) | Bounds live calls to `3 × N`, avoids overlapping-window refetches, and keeps historical operations offline |
| **D-ZONECRED** | A complete cycling power-zone distribution may produce a default-off direct-share stimulus candidate inside `measuredEffort`; production remains TE-derived | [ADR-0022](../adr/0022-zone-derived-completed-training-credit.md) | Granularity is measured without pretending it establishes exact intent or calibrated dose-response |
| **D-MODE** | `evergreen` and `event_directed` are first-class modes; event strategy is a separate capability | [ADR-0017](../adr/0017-training-intent-profile-and-planning-modes.md) | Cycling can use a structured plan while other existing event categories retain demand-derived direction |
| **D-DOSE** | Evidence-derived adaptation dose precedes capacity and role packing | [ADR-0017](../adr/0017-training-intent-profile-and-planning-modes.md) | Exercise evidence speaks in dose dimensions; a session is a container, not the physiological requirement |
| **D-CAP** | Real sessions, minutes, and windows constrain dose packing; they do not define the dose | [ADR-0017](../adr/0017-training-intent-profile-and-planning-modes.md) | Three 25-minute sessions and three 90-minute sessions are not equivalent capacity |
| **D-COVSET** | The coverage catalog becomes a named generic-plan registry, not an event-shaped module constant | [ADR-0017](../adr/0017-training-intent-profile-and-planning-modes.md) | Evergreen needs to be a peer plan descriptor, not a fabricated event phase |
| **D-OWNERSHIP** | Each preference field has one persisted authority | [ADR-0017](../adr/0017-training-intent-profile-and-planning-modes.md) | Two live preference models create contradictory valid states with no safe merge rule |
| **D-ORG** | Persist only executable Auto/Adaptive Hybrid policy | [ADR-0017](../adr/0017-training-intent-profile-and-planning-modes.md) | A valid stored choice must not make normal recommendation generation fail |
| **D-TAPERSCOPE** | Taper requires a real event; a star rating is not one | [ADR-0017](../adr/0017-training-intent-profile-and-planning-modes.md) | `deriveEventPriority(5) → 'A'` currently grants a dated `general_target` goal a 14-day taper |
| **D-RESERVE** | Allocate exact, eligible minimum coverage roles before support work | [ADR-0018](../adr/0018-weekly-allocation-and-role-reservations.md) | Anchor modifiers cannot preserve a future role opportunity in a greedy loop |
| **D-FEASIBILITY** | Reuse production eligibility and revalidate reservations after every pick | [ADR-0018](../adr/0018-weekly-allocation-and-role-reservations.md) | A second planner would drift from safety, spacing, and fatigue gates |
| **D-BOUND** | One deterministic search budget; exhaustion is `unresolved_search_budget`, never a miss | [ADR-0018](../adr/0018-weekly-allocation-and-role-reservations.md) | A wall-clock cut-off would make identical input plan differently on different devices |
| **D-SUPPORT** | Supporting work may not destroy the last safe allocation | [ADR-0018](../adr/0018-weekly-allocation-and-role-reservations.md) | Reduced-dose support is useful only when it preserves required role opportunity |
| **D-MISS** | Forecast required-role misses are typed, first-class diagnostics | [ADR-0018](../adr/0018-weekly-allocation-and-role-reservations.md) | Safety-forced omission must be distinguishable from a scheduling defect |
| **D-NO-BEAM** | Keep production greedy; do not treat this fix as beam-search adoption | [ADR-0018](../adr/0018-weekly-allocation-and-role-reservations.md) | ADR-0015 deferred adoption for measured latency and coaching-review reasons |
| **D-EXT** | `externally_planned` is a third planning mode; the generated planner is retained as a labelled fallback | [ADR-0019](../adr/0019-externally-authored-plans-and-session-adjudication.md) | Selection and adjudication are already separate modules; only selection is being replaced |
| **D-CANDIDATE** | An imported session is a candidate, never a prescription — every gate applies | [ADR-0019](../adr/0019-externally-authored-plans-and-session-adjudication.md) | It is the only thing the app does that reading the plan on a phone does not |
| **D-SHIM** | Imported sessions reach the engine as synthetic templates, not by widening `Recommendation` to a union | [ADR-0019](../adr/0019-externally-authored-plans-and-session-adjudication.md) | Confines the change to one adapter instead of six modules, and keeps replay coherent |
| **D-EXTTIER** | Imported sessions get an `authoredExternal` rung on the existing evidence ladder; no cost input is accepted | [ADR-0019](../adr/0019-externally-authored-plans-and-session-adjudication.md) | An AI asked for a calibrated load figure supplies a confident one, silently moving the `modify` ceiling |
| **D-RELDATE** | Sessions carry week index and day preference; the plan header carries one absolute date | [ADR-0019](../adr/0019-externally-authored-plans-and-session-adjudication.md) | Removes calendar arithmetic from the authoring AI, where LLM plans most reliably fail |
| **D-IMMUT** | The imported revision is immutable and content-hashed; placement is a separate overlay | [ADR-0019](../adr/0019-externally-authored-plans-and-session-adjudication.md) | ADR-0010 replay needs the exact bytes a decision was made from |
| **D-NOTRAVEL** | Travel stays an `AuthoredPlanBlock` and is excluded from the import schema | [ADR-0019](../adr/0019-externally-authored-plans-and-session-adjudication.md) | Travel is the athlete's calendar; including it would apply the dose reduction twice |
| **D-CRITIQUE** | The weekly planning machinery is repointed to advisory critique, not retired | [ADR-0019](../adr/0019-externally-authored-plans-and-session-adjudication.md) | An external AI holds no fatigue state or adherence history and cannot produce this |
| **D-NOPARSE** | JSON import only; no in-app model call in this phase | [ADR-0019](../adr/0019-externally-authored-plans-and-session-adjudication.md) | A non-deterministic transform at the persistence boundary conflicts with ADR-0010 |
| **D-EVENT** | A target event reconciles onto `FixedActivity` and is adjudicated for advice, never permission | [ADR-0019](../adr/0019-externally-authored-plans-and-session-adjudication.md) | Telling an athlete to skip a race they entered is not the speech act the app has standing to make |
| **D-IRREDUCIBLE** | `scaling.reducible: false` sends a short-of-full readiness to `defer`, not to a prescribed compromise | [ADR-0019](../adr/0019-externally-authored-plans-and-session-adjudication.md) | Otherwise "ride easy and retry Thursday" gets prescribed as the same session at lower volume |
| **D-MSESSION** | `SessionDefinition` is the source-neutral executable content contract; catalog, external and manual sources adapt to it | [ADR-0023](../adr/0023-multidomain-session-authoring-execution-and-evidence.md) | Eliminates separate source models across runner, authoring, and planning |
| **D-MRECORDS** | Definition, occurrence, execution prescription and performed execution are distinct records/lifecycles | [ADR-0023](../adr/0023-multidomain-session-authoring-execution-and-evidence.md) | Separates static authored definitions from mutable execution state and historical audit |
| **D-MAUTH** | Date-scoped athlete occurrences explicitly replace/add; `save_only` creates no occurrence, `schedule`/`unplanned_log` have no engine surface | [ADR-0023](../adr/0023-multidomain-session-authoring-execution-and-evidence.md) | Enforces hard clinical/readiness gating while keeping execution runners accessible without engine entanglement |
| **D-MENTRY** | Performed rows are subcollection entries; v1 Strength arrays remain read-only compatible | [ADR-0023](../adr/0023-multidomain-session-authoring-execution-and-evidence.md) | Prevents document write contention during live set logging and avoids bulk migrations |
| **D-MSNAP** | Recommendations store reference-only bindings (`prescriptionHash`); snapshots live in separate write-once content-addressed documents | [ADR-0023](../adr/0023-multidomain-session-authoring-execution-and-evidence.md) | Eliminates Firestore document size pressure while preserving bit-exact replay |
| **D-MCHOICE** | Authored branch points are bounded option sets presented to the athlete, not evaluated rules | [ADR-0023](../adr/0023-multidomain-session-authoring-execution-and-evidence.md) | Keeps execution purely deterministic without runtime script evaluation |
| **D-MOBS** | Metrics retain unit, source, protocol, validity and comparison-series provenance | [ADR-0023](../adr/0023-multidomain-session-authoring-execution-and-evidence.md) | Prevents uncalibrated comparisons across disparate testing conditions |
| **D-MRESP** | `DailySubjectiveCheckin.tissueResponses` remains the sole tissue authority; response records store occurrence linkage | [ADR-0023](../adr/0023-multidomain-session-authoring-execution-and-evidence.md) | Preserves single source of truth for tissue readiness |
| **D-MPOLICY** | Step-derived profiles, response-based progression, automatic option selection and domain exposure remain default-off evidence candidates | [ADR-0023](../adr/0023-multidomain-session-authoring-execution-and-evidence.md) | Adheres to repository evidence discipline before promoting candidates to production |
| **D-MS-ORIGIN** | Measurement provider and transport are separate provenance dimensions | [ADR-0027](../adr/0027-source-aware-multisource-health-observations.md) | Google Health transport does not convert Garmin or Eight Sleep data into a "Google" measurement |
| **D-MS-OBS** | Multisource recovery enters through a day-source bundled observation layer | [ADR-0027](../adr/0027-source-aware-multisource-health-observations.md) | Keeps daily recovery snapshot decoupled from vendor-named fields while optimizing 28-day baseline reads |
| **D-MS-SEM** | Metric identity includes measurement semantics, not only physical units | [ADR-0027](../adr/0027-source-aware-multisource-health-observations.md) | Equal units do not establish equal measurement processes or physiological equivalence |
| **D-MS-BASE** | Longitudinal baselines are source-specific by default with explicit maturity states | [ADR-0027](../adr/0027-source-aware-multisource-health-observations.md) | Prevents device/sensor changes from inducing baseline jumps or false anomaly alarms during warm-up |
| **D-MS-NOAVG** | Raw cross-device physiological values are not averaged | [ADR-0027](../adr/0027-source-aware-multisource-health-observations.md) | Cross-device values are normalized relative to their own baselines before comparison |
| **D-MS-DIM** | Multiple sensors must not double-count one physiological dimension | [ADR-0027](../adr/0027-source-aware-multisource-health-observations.md) | Recovery policy reasons in physiological dimensions, not sensor count |
| **D-MS-RAW** | Recovery-critical Google Health ingestion uses provenance-preserving raw data | [ADR-0027](../adr/0027-source-aware-multisource-health-observations.md) | Third-party reconciliation collapses disagreement before engine can evaluate evidence |
| **D-MS-GARMIN** | Direct Garmin remains a specialist source for training/recovery and activities | [ADR-0027](../adr/0027-source-aware-multisource-health-observations.md) | Preserves deep Garmin sports intelligence that is not exported to Health Connect |
| **D-MS-STEPS** | Step count provenance remains locked to direct Garmin ($D-1$ completed calendar day) | [ADR-0027](../adr/0027-source-aware-multisource-health-observations.md) | Prevents aggregated third-party step counts from corrupting fatigue ambient step deductions |
| **D-MS-GH** | Google Health is an optional read-only transport | [ADR-0027](../adr/0027-source-aware-multisource-health-observations.md) | No write scopes required; morning recommendation never hard-depends on Google Health |
| **D-MS-8S** | Eight Sleep through Google Health is capability-probed, not assumed | [ADR-0027](../adr/0027-source-aware-multisource-health-observations.md) | Empirical real-account probe must observe Eight Sleep export before building dependent architecture |
| **D-MS-FAIL** | Secondary-source failure degrades safely to direct Garmin + subjective | [ADR-0027](../adr/0027-source-aware-multisource-health-observations.md) | Secondary source outages emit degradation telemetry without blocking recommendations |
| **D-MS-EVID** | Observation authority precedes recommendation authority | [ADR-0027](../adr/0027-source-aware-multisource-health-observations.md) | Promoting a source requires shadow observation, baseline stability, and simulation evidence |
| **D-8S-DIRECT** | Prefer direct read-only ingestion as `provider=eight_sleep`, `transport=eight_sleep_direct` | [ADR-0030](../adr/0030-eight-sleep-direct-private-api-transport.md) | Google Health route proved unreliable for authoritative Eight Sleep acquisition |
| **D-8S-READONLY** | Auth, identity and recovery trends only; no bed-control writes | [ADR-0030](../adr/0030-eight-sleep-direct-private-api-transport.md) | Keeps the connector observation-only, matching D-8S-NO-AUTHORITY's scope boundary |
| **D-8S-OWN** | Own the minimal private protocol instead of adding reverse-engineering dependencies | [ADR-0030](../adr/0030-eight-sleep-direct-private-api-transport.md) | Isolates drift behind a small tested connector without unmaintained upstream library risk |
| **D-8S-SECRETS** | Copy no mobile/community client credentials; require runtime configuration | [ADR-0030](../adr/0030-eight-sleep-direct-private-api-transport.md) | Prevents committing reverse-engineered public credentials into source control |
| **D-8S-FAIL-CLOSED** | Auth/HTTP/rate-limit/schema errors fail closed and preserve prior observations | [ADR-0030](../adr/0030-eight-sleep-direct-private-api-transport.md) | Outages must never masquerade as authoritative empty data to observation reconcilers |
| **D-8S-NO-AUTHORITY** | Ingestion is observation-only; no recommendation/fusion change without evidence | [ADR-0030](../adr/0030-eight-sleep-direct-private-api-transport.md) | Maintains multi-source baseline maturity and prospective shadow discipline under ADR-0027 |

Five of the **accepted** decisions — **D-KWD**, **D-GATE**, **D-LIFE**, **D-RECOV**, and the
withdrawal inside **D-FUSE** — correct errors in earlier drafts and came out of PR #5 review
rounds rather than from the original analysis.

### Archived

* [Workout library expansion](./0000-workout-library-expansion.md) — `Implemented`
  2026-08-07. Retained because §1.2 is still the fullest written description of the
  two selection paths; its line references are stale (see F9).

---

## Task status

Every work item inside a plan carries a status marker on its heading and a matching row in
that plan's **Task board**:

| Marker | Meaning |
|:--:|---|
| `[ ]` | Not started |
| `[-]` | In progress |
| `[x]` | Finished |

Update **both** the heading marker and the board row in the same commit — a board that
disagrees with its headings is worse than no board, because it will be trusted.

A task is `[x]` only when its own *Done when* condition holds, not when the code was
written. Where a task's outcome is a measurement rather than a migration (notably Phase
5.1), recording a negative result satisfies it — see D-BEAM.

Phase-level `Status` (`Approved` / `Ready`) is about the *plan*; task markers are about
the *work*. A `Ready` plan can be entirely `[ ]`, and an `Approved (blocked)` plan should
be.

---

## Conventions that exist because they were violated

Both of these were added after a document in this directory misled a reader. They are
cheap to follow and the failure mode is expensive.

### Reference symbols, never line numbers

Write `` `rules.ts` `evaluateEnvelopes` `` or `` `prescription.ts:workoutForTemplate` ``.
Do **not** write `` `rules.ts:544-556` ``.

Line numbers drift within hours of being written. A 2026-08-08 audit of this directory
found 91 line references, and a six-sample spot check found **three already pointing at
the wrong code** — all written the same day. An agent following a stale line reference
lands on unrelated code and either acts on it or burns time reconciling it. Symbol names
survive refactors, are greppable, and fail loudly when renamed rather than silently
pointing somewhere plausible.

### An `Implemented` plan must not read like a work list

When a plan flips to `Implemented`, **strike through or delete its findings, "problems
found", and "fix this" sections**, keeping the outcome summary. Do not leave a
pre-implementation problem statement sitting in the present tense.

This is not hygiene. On 2026-08-08 an already-fixed P1 from
[`0000-workout-library-expansion.md`](./0000-workout-library-expansion.md) §1.3 was
re-reported as a live defect three times — in two PR comments and a summary — because the
archived plan still described it in the present tense with a "fix in Phase 1"
instruction. `Status: Implemented` in the header was not a strong enough signal; the body
read as current, so it was treated as current.

Every archived plan therefore also carries a reader warning at the top stating that it is
a historical record and that its findings must be verified against the code before being
acted on.

---

## Writing a plan

Keep them executable. A plan that cannot be picked up by someone who did not write it is
not finished. Each should have:

1. **Goal** — one or two sentences, no preamble.
2. **Preconditions** — what must be true before starting.
3. **Work items** — numbered, each naming real files and a concrete change.
4. **Tests to add** — named, with the behaviour asserted.
5. **Acceptance criteria** — a checklist that can be verified, not described.
6. **Risks & rollback** — including what to do if the change is wrong.
7. **Out of scope** — the adjacent work this plan deliberately does not do.
8. **Docs to update** — ADRs to write or amend, architecture docs to correct.

Reference symbols rather than line numbers (see the convention above).

Each work item should be implementable by someone who has not read the rest of the
document: name the real files, state the current behaviour, state the change, and give a
verifiable *Done when*. If a task needs a decision made first, say so and point at the
decision register rather than leaving the implementer to choose.

Prefer to state the smallest change that closes the finding. Where a plan proposes both a
tactical fix and a structural one, say which unblocks work now and which is the
destination.

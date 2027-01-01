> **Output from before the fixes.** Synthetic data, exported from the audited code. It shows the missing upcoming
> sessions and loads that [PR #1302](https://github.com/Szczepanov/adaptive-training-recommender/pull/1302) adds. Everything below this note is the original output.

# Ledger update — 2027-01-10 (planning)
schema: ledger-export-v1 · exportedAt 2027-01-10T18:00:00Z
states: measured unless noted; source shown per group
window: 2026-12-28…2027-01-10
use: refresh export for starting a new chat — full user context, upcoming sessions for the next 14 days

## Today (2027-01-10)
check-in: no record for 2027-01-10 (measured)
recovery: no record for 2027-01-10 (measured)
flags: illness_anomaly unknown (not_recorded; definition v1); illness_risk_symptom unknown (not_recorded; definition v1); injury_constraint_touches_session unknown (not_recorded; definition v1); recovery_beyond_baseline unknown (not_recorded; definition v1)
placements: none dated 2027-01-10

## Yesterday (2027-01-09)
performed: none recorded for 2027-01-09 (measured)

## Upcoming (2027-01-11…2027-01-24)
placements: measured, none after 2027-01-10

## Sources
assessment_attempts: unavailable
metric_observations: unavailable
training_settings: missing

## Flags
illness_anomaly, illness_risk_symptom, injury_constraint_touches_session, recovery_beyond_baseline: unknown (not_recorded) 2026-12-28…2027-01-09 (definition v1)

## Facts
### performedTraining (performed_training_occurrences; adaptive)
#### pto-1 (2027-01-04)
status: active
modality: Strength
executedDefinitions: &#91;{"executionId":"exec-1","executedDefinition":"authored"}&#93;
structuredEntries: {"exerciseCount":1,"setCount":2}
plannedSets: 11 sets
workSets: 2 sets
warmupSets: 0 sets
linkedResponseIds: none
missing: startedAt, endedAt, durationMin (missing)

assessments: unavailable, no rows (metric_observations)

no rows (measured): recovery, checkins, sessionResponses, bodyComposition, nutrition, activities, events

## Derived
### biometric_baselines
definition: Rolling biometric baselines (ADR-0024)
window: 7d,28d
missing: value, sleepScore7dAvg, sleepScore28dAvg, sleepScore28dStdev, restingHr7dAvg, restingHr28dAvg, restingHr28dStdev, hrv7dAvg, hrv28dAvg, hrv28dStdev, respiration7dAvg, respiration28dAvg, respiration28dMad, sleepScore_delta28d, restingHr_delta28d, hrvOvernightAvg_delta28d, respirationAvg_delta28d (missing)
### subjective_baselines (daily_subjective_checkins)
definition: Subjective baseline averages and variability
window: 7d,28d
recordedDays: 7d 0, 28d 0
missing: readiness_recentAvg, readiness_longAvg, readiness_variability, sleepQuality_recentAvg, sleepQuality_longAvg, sleepQuality_variability, fatigue_recentAvg, fatigue_longAvg, fatigue_variability, soreness_recentAvg, soreness_longAvg, soreness_variability, mentalStress_recentAvg, mentalStress_longAvg, mentalStress_variability, motivation_recentAvg, motivation_longAvg, motivation_variability, readiness_delta28d, sleepQuality_delta28d, fatigue_delta28d, soreness_delta28d, mentalStress_delta28d, motivation_delta28d (missing)
not_yet_supported: d_minus_1_step_normalization, rolling_performed_training_load

## User context
note: since, revisions are not_yet_supported (ledger) unless noted
injuries: missing, no rows (training_settings)

### equipment (athlete)
equipment: missing 7 fields — free_weights, cable_machine, treadmill, indoor_bike, pullup_bar, outdoor_bike, swim_access (missing)
### environment (athlete)
environment: missing 3 fields — defaultEnvironment, weekdayMaxMinutes, weekendMaxMinutes (missing)
### guardrails (athlete)
guardrails: missing 4 fields — avoid_high_impact, avoid_heavy_lower_body, avoid_overhead_pressing, avoid_heavy_spinal_loading (missing)
### preferences (athlete)
recovery: mixed · timeOfDay: morning · defaultTime: 60 min weekday, 90 min weekend
modalities: preferred: Cycling (none deprioritized/avoided)
missing: unavailableModalities (missing)
### goals (goals; athlete)
goal-2 (2027-06-30): Milestone: squat 155 kg [P2, strength]
description: Mid-year checkpoint toward 180 kg.
performanceTarget: {"kind":"performance_metric","metricId":"strength_1rm_kg","subjectRef":{"kind":"exercise","exerciseId":"back_squat"},"targetValue":155}
goal-3 (2027-06-30): Milestone: deadlift 215 kg [P2, strength]
description: Mid-year checkpoint toward 240 kg.
performanceTarget: {"kind":"performance_metric","metricId":"strength_1rm_kg","subjectRef":{"kind":"exercise","exerciseId":"conventional_deadlift"},"targetValue":215}
goal-0 (2027-12-31): Squat 180 kg [P1, strength]
description: Baseline 140 kg tested.
performanceTarget: {"kind":"performance_metric","metricId":"strength_1rm_kg","subjectRef":{"kind":"exercise","exerciseId":"back_squat"},"targetValue":180}
goal-1 (2027-12-31): Deadlift 240 kg [P1, strength]
description: Baseline 200 kg tested.
performanceTarget: {"kind":"performance_metric","metricId":"strength_1rm_kg","subjectRef":{"kind":"exercise","exerciseId":"conventional_deadlift"},"targetValue":240}
goals missing: targetMetric, targetValue, targetUnit, targetOutcome, eventCategory, eventLifecycle, timing (not_recorded)

no rows (measured): travel, venueRestrictions, availability, events, constraints

missing: trainingDislikes (not_yet_supported)

## Coaching history
### planRevisions (external_plan_revisions; adaptive)
#### synthetic-2027-m1@1 (2027-01-02)
contentHash: 712b133ccc82…
importedAt: 2027-01-02T08:00:00Z
schema: adaptive-training-recommender/external-plan@6
authorRationale: Roadmap 2027: Q1 volume base; Q2 strength; Q3 intensification; Q4 peak. M1 = accumulation, week 4 deload.

### plannedToPerformed (planned_to_performed; adaptive)
#### synthetic-2027-m1@1:w1-squat:pto-1 (2027-01-04)
planId: synthetic-2027-m1
revision: 1
sessionId: w1-squat
performedOccurrenceRef: pto-1

no rows (measured): placements, overrides

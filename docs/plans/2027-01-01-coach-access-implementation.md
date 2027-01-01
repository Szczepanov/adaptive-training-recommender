# Coach access and automatic shift: implementation plan

- **Status:** Implemented. The sections below record what was asked for; they are not open work. For current behaviour
  see [user flows](../architecture/user-flows.md) and [coach onboarding](../ops/coach-onboarding.md).
- **Decision source:** [ADR-0055](../adr/0055-athlete-granted-coach-access.md)
- **Behaviour:** [design](../superpowers/specs/2027-01-01-coach-access-design.md). Where the two differ, the design wins.
- **Delivery:** **one pull request.** The list below is working order inside that PR, not a set of releases. Do not ship
  part of it, and do not add a feature flag.

## Ground rules for the implementer

- Read `CLAUDE.md`, ADR-0053, ADR-0055 and the design first. The design answers product questions. Ask only if
  following it would break an invariant.
- Keep `useAuth().userId` as the signed-in person everywhere. Never swap it for the athlete's id, and never mount
  `Home`, `PlanView`, `Preferences` or `SessionRunner` for an athlete: they write on load.
- Use synthetic data only. The repository is public.
- New shift code goes outside `app/src/engine/`. If `check-policy-drift.mjs` asks for a version bump, find out why
  before bumping: no recommendation should change.
- Write each test before the code it covers.

## What exists and can be reused

| Need | Use |
|---|---|
| Plan publish, revision checks, overlay and history writes | `externalPlanService.ts`: `import`, `savePlacement`, `buildPlacementChange` |
| Dates currently shown | `externalPlacement.ts` `resolvePlacement`; `activeExternalPlanService.ts` |
| Evidence that a session was done | `sessionExecutionService`, `sessionOccurrenceService`, the planned-to-performed read in `ledgerExportService.ts`; same rule order as `classifyPlacementOutcome` |
| Session form | `ManualSessionBuilder` |
| Import preview | `ExternalPlanImport`, `PlanPreview`, `preflightExternalPlanImport` |
| Maxes | `applyEstimated1RmEdit` (writes `manual` today) |
| Weekly export | `ledgerExportService.build(userId, request)` and its existing renderers |
| Goals form | `Goals` |
| Dialog behaviour | `useOverlayDialog` |
| Rules source | `app/rules/*.rules`, then `npm run rules:build`. Never edit `firestore.rules` by hand |

## Work list

### 1. Rules

Files: `00-header.rules`, `01-users-core.rules`, `03-external-plans.rules`, a new `11-coaching.rules` registered in
`build-firestore-rules.mjs`, and read conditions in the other modules.

Add to the header (shape, not final text):

```text
function grantPath(userId) { return /databases/$(database)/documents/users/$(userId)/coach_grants/$(request.auth.uid); }
function isActiveCoach(userId) { return request.auth != null && get(grantPath(userId)).data.status == 'active'; }
function canRead(userId) { return isOwner(userId) || isActiveCoach(userId); }
function changePath(userId, id) { return /databases/$(database)/documents/users/$(userId)/coach_changes/$(id); }
function isAttributedCoachWrite(userId, areas) {
  let before = get(grantPath(userId)).data;
  let after = getAfter(grantPath(userId)).data;
  return before.status == 'active'
    && after.lastChangeId is string
    && !exists(changePath(userId, after.lastChangeId))               // a record covers one commit only
    && getAfter(changePath(userId, after.lastChangeId)).data.coachUid == request.auth.uid
    && getAfter(changePath(userId, after.lastChangeId)).data.area in areas;
}
function canWrite(userId, areas) { return isOwner(userId) || (request.auth != null && isAttributedCoachWrite(userId, areas)); }
```

- Replace `isOwner` with `canRead` only on collections in the design's read list.
- Leave `isOwner`, `hasOwnedUserId` and `keepsOwnership` unchanged. Add `canWrite` equivalents and use them only in the
  design's five write areas. Keep every delete owner-only.
- `preferences/profile`: a coach update also requires `diff(resource.data).affectedKeys()` within the four allowed keys.
- `coach_changes`: creation requires an active coach, `coachUid == request.auth.uid`, document id equal to the grant's
  `lastChangeId` after the commit, `createdAt == request.time`, and exact bounded keys. No update or delete.
- Areas: `goals` for goals; `setup` for training settings; `setup` or `maxes` for preferences; `schedule` for coaching
  settings; `plan` or `schedule` for external plans.
- The coach's own grant update applies the same new-record condition.
- `coach_grants`: the owner can create, re-accept after revocation with a new invite, or revoke. The coach can read
  their own grant at any status, change only `lastChangeId` while `active`, or set `revoked`.
- `coach_invites`: any signed-in user may `get` by id. `list` requires `resource.data.coachUid == request.auth.uid`.
  Only an `open`, unexpired invite can be accepted or cancelled. `expiresAt` may be at most 7 days after
  `request.time`.
- Add `placement_meta/current` under a plan revision: exact bounded keys, `setBy` at most 120 entries, and
  `placementUpdatedAt` equal to the overlay's `updatedAt` after the commit. No delete. The overlay's own rule is unchanged.
- Accept `origin` and `changedBy` in placement history. `changedBy`, when
  present, must equal `request.auth.uid`. For a coach write, `origin` must be `coach`.
- `06-recommendations.rules` needs no change: a coach has no access to it.
- The minified size was 105,899 of 118,000 bytes on 2027-01-01. Stay within the budget. Do not raise it.

**Limits to prove, not assume:** run the largest coach import (120 sessions, 26 rest days, a declared replacement) in
the emulator. It must pass the 1,000-expression limit and the 10/20 document-access limits.

### 2. Coach services

New folder `app/src/coaching/`:

| File | Responsibility |
|---|---|
| `models.ts`, `validation.ts` | Types and strict parsers for the four new documents |
| `inviteService.ts` | Create, cancel, read, accept (one batch), list for a coach |
| `grantService.ts` | Read and revoke a grant, list grants for an athlete |
| `coachWrite.ts` | `CoachWriteContext { coachUid, area, summary }` and `stageCoachChange(writer, athleteId, context)` for a batch or transaction |
| `coachingSettingsService.ts` | Shift on/off and training days |
| `rosterService.ts` | One row per athlete; one athlete's failure must not break the list |

Extend these services with an **optional** `CoachWriteContext`. Without it, behaviour and payloads stay identical:

- `goalService` `createGoal` and `updateGoal`: a transaction when the context is present.
- `trainingSettingsService` `updateTrainingSettings`: stage inside its transaction. A missing profile is an error for a
  coach. Read with `peekTrainingSettingsState`, because `getTrainingSettings` can create data.
- `preferencesService`: add `updateAsCoach`, a transaction that re-reads the document and writes only the edited fields.
- `externalPlanService` `import` and `savePlacement`: stage inside the existing transactions, and set `origin: 'coach'`
  and `changedBy`.

Give `applyEstimated1RmEdit` a `source` argument that defaults to `manual`; the coach passes `coach`.

Create the change id once per user action and reuse it for SDK retries.

`firestoreReadRetention.ts` forbids retaining a document written by a transaction, and goals and preferences use retained
reads. Coach paths must therefore call `releaseRetainedReads()` after each commit and before reading again.

### 3. Automatic shift

New folder `app/src/planShift/`:

- `planShift.ts`, pure, with no clock or Firestore:

```ts
type ShiftResult =
  | { kind: 'none' }
  | { kind: 'confirm'; sessions: { sessionId: string; date: string }[] }   // unlinked activity on that date
  | { kind: 'paused'; reason: 'long_gap' | 'event' | 'no_room'; missedSince: string }
  | { kind: 'shift'; assignments: ExternalPlacementAssignment[]; missedSince: string };

function planShift(input: {
  plan: AnyExternalTrainingPlan; overlay: ExternalPlanPlacement | null; placed: readonly PlacedSession[];
  effectiveFrom: string; nextEffectiveFrom: string | null; today: string;
  startOn?: string;                       // set for a restart; skips the long_gap check
  trainingDays: readonly ExternalWeekday[]; blockedDates: ReadonlySet<string>;
  evidence: ReadonlyMap<string, 'started' | 'completed' | 'possible'>;
}): ShiftResult;
```

- The result pins **every** unsuperseded session on or after `effectiveFrom`, so unmoved sessions cannot drift when
  occupancy changes. Unmoved ones keep their status and date; moved ones get `moved` and `movedFrom`.
- `planShiftService.ts` reads the evidence, calls `planShift`, and saves through `savePlacement` with a new
  `expectedUpdatedAt` option. The transaction aborts if the overlay changed. It also holds `undoShift` (restore the
  event's `previous`, mark sessions `completed`, run again) and `restartPlan`.
- Use server reads for the evidence, so a stale cache cannot look like a missed session.
- **Shift and session start must exclude each other, across devices.** Use the lock `startExecution` already writes in its
  transaction (`session_execution_locks`, keyed by date and occurrence id):
  - the shift transaction reads the lock for every session it moves off today or an earlier date, using
    `deterministicExternalPlanOccurrenceId` and any occurrence already found as evidence. If a lock exists, it aborts,
    reads the evidence again and recalculates;
  - for an external-plan session, the `startExecution` transaction reads the overlay and `placement_meta`. If the
    metadata is current and the session's date is no longer the date being started, it rejects with a typed error and
    follows the existing failed-launch rollback.

  Each side reads a document the other writes, so whichever commits second sees the first. Cancelling a pending shift
  locally is not enough. A coach's move or restart uses the same check.
- `savePlacement` writes `placement_meta` in the same transaction whenever it already exists or the writer is not the
  athlete. It keeps `setBy` entries for sessions it did not change. Only the shift itself keeps or sets `autoShift`.
  Accounts that never use these features get no new document.
- Call it from `App.tsx` `loadDecisionInput`, before the day is composed, with the 5-second limit from the design. Do
  not call it while a session is running.
- In `activeExternalPlanService.resolveActivePlanState`, a plan may govern up to 14 days past `planEndDate`, but only
  while its overlay has an occupying session on or after that date. Read the overlay only inside that window.
- Leave `validateExternalPlanPlacement` unchanged, so overlays and the assignments inside history events keep their
  current shape. Give `placement_meta` its own validator. An unreadable one counts as missing.
- The shift sets `setBy` to `auto_shift` for assignments it adds or moves, and leaves others untouched. Coach writes set
  `coach` the same way.
- In the ledger export, `changedByAthlete` is false for a session listed in `setBy`. With no metadata, output must stay byte-identical, so a running D-EVAL block is unaffected.

### 4. Coach screens

- Add `coach` to `Screen`, `SCREEN_LABELS` ("My athletes"), `ROUTED_SCREENS` and `DRAWER_GROUPS`. The selected athlete
  is component state, never part of the URL.
- New components in `app/src/components/coaching/`: `CoachHome`, `AthleteWorkspace`, `AthleteSetup`, `AthletePlan`,
  `AthleteTraining`, `PlanEditor`. Key `AthleteWorkspace` by athlete id so no state crosses athletes.
- `AthleteWorkspace` checks the grant on opening. On `permission-denied` it re-reads the grant and
  clears itself only if the grant is not active. On unmount it calls
  `releaseRetainedReads`.
- Extract the editable fields of `ManualSessionBuilder` into a shared `SessionDefinitionForm`. The builder keeps its
  current behaviour and adds only its destination sheet. `PlanEditor` uses the form without it.
- `Goals` and `ExternalPlanImport` take an optional coach context. With it, hide delete, skip intent-block activation,
  skip `Goals`' read of `training_intent/profile` (owner-only), and take the planning mode as `ledger`. `AthleteSetup` is a new small form. Do not reuse `TrainingSettings` or
  `Preferences`, which mount panels that write or expose device connections.
- `rebasePlan.ts` (pure, in `planShift/`) turns the shown schedule into the next revision: week and weekday from the
  shown date, `flexibility: 'preferred'` for everything not `fixed`, dropped and superseded sessions left out,
  `weekCount` extended when needed up to 26 and a typed error beyond that, intent blocks carried over unchanged. It
  removes inherited `replacesSessionId` values, which `validateReplacementsAgainstPrevious` would reject one revision
  later; only replacements authored in this draft are kept.

### 5. Athlete screens

- `InviteConsent`, shown before the rest of the app when `?invite=` is present and the user is signed in. The code must
  survive sign-up. Remove the parameter after accepting or declining. Show clear messages for expired, used, cancelled
  and own invites.
- With an active grant: no `OnboardingWizard`, and the initial route is `home` in place of the required check-in route.
  Apply this in the `loadDecisionInput` failure path too. If the grant itself cannot be read, use today's behaviour.
- `CoachAccessSection` in Preferences: what the coach can access, the last 20 changes, and removal with confirmation.
- Home: one shared notice line for coach changes, shifts, the "Did you do…?" question and the paused state.

### 6. Documentation

Update `docs/architecture/user-flows.md`, `account-scoped-ui-state.md`, `docs/external-plan-schema.md` (what `ifMissed`
means under automatic shift), `ledger-export-contract.md`, `AGENTS.md` (the two new packages), and the row in
`docs/plans/README.md`. Add `docs/ops/coach-onboarding.md`: how to invite, set up and remove an athlete.

## Tests that must exist

**Rules (emulator).** For each readable and writable collection: owner, active coach, revoked coach, other user,
signed-out. Also:

- coach write with no change record, an old record (including alternating between two old ones), another coach's record,
  or a record for the wrong area: denied;
- the first coach write after acceptance, and after re-acceptance: allowed;
- coach delete of anything, a write to any log, or a read of any owner-only collection: denied;
- coach changing a fifth preferences key, `engineRecommendationsEnabled` for example: denied;
- accepting an expired, used, cancelled or own invite, or creating a grant without an invite: denied;
- writing right after revocation, and re-accepting with the old invite: denied;
- listing invites or athletes of another coach: denied;
- the largest plan import by a coach: allowed.

**Shift (unit).** Every example row in design section 6; every stop reason at its boundary (6 and 7 days, 14 and 15
days); `drop`; fixed and event sessions; two sessions on one day with one done; execution recorded under an earlier
revision; revision effective mid-week; incomplete evidence; daily misses reaching the 7-day stop; running twice gives
`none` the second time; undo of one and of several missed sessions; DST weeks in March and October.

Property test over generated plans: order is kept, no session moves earlier, no movable session lands on a blocked date,
no content changes, no session is lost or duplicated.

**Shift against session start (emulator, real transactions).** The app opens after the 5-second limit and today's session
is started before the pending shift commits: the session stays. A second device starts it between the shift's evidence
read and its commit: the session stays. The shift commits first and a stale screen starts the old date: the start is
rejected, nothing is left active, and the reloaded plan can be started.

**Rollback.** Overlays, history events and metadata written by every new path: the overlays and events pass the validator
and history reader as they were before this PR (keep a frozen copy as a test fixture).

**Services.** A plan with an earlier declared replacement can be rebased and published. Without a coach context, payloads are unchanged for every extended service. `rebasePlan` output passes
`validateExternalPlanImport` and resolves to the same dates.

**Browser (E2E), synthetic accounts in two browser contexts:**

1. Coach invites; a new athlete signs up from the link and accepts; the coach enters goals, a max, training days and a
   plan; the athlete reloads, lands on Home, sees today and the next days, and starts the session with no other step.
2. The athlete misses a day; on opening, the sessions have moved; **I did it** moves them back.
3. The coach edits the shifted plan and publishes; the athlete's dates do not jump back.
4. After a long gap, the plan is paused; the coach restarts it.
5. The athlete removes access; the coach's next action fails and the screen clears.
6. An account with no coach and no shift behaves as before.

Check mobile and desktop widths and keyboard use against `docs/standards/ui-ux.md`.

## Done when

- Every design section is implemented and every test above passes.
- `make verify` and the policy-drift check pass; a security review of the rules and coach services has no open finding.
- The PR description lists what was run, and names anything that was not.

## Release

Use the normal production workflow. Rules must be live before the web app, because old rules reject the new fields.
Rolling back: restore the previous web app and keep the new rules, which still accept everything the old app writes. No
data migration is needed: overlays and history keep their current shape, and the old app ignores `placement_meta`. While
rolled back, nothing shifts automatically, coaches have no screen, and sessions shifted past the plan's last week are not
shown. If the new version returns, metadata older than the overlay is ignored.

After release, run the E2E journeys 1, 2 and 5 by hand with two throwaway accounts before inviting anyone.

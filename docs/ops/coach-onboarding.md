# Coach onboarding

How to invite, set up and remove an athlete. Decision: [ADR-0055](../adr/0055-athlete-granted-coach-access.md).

## Before inviting anyone

Release with the [normal production workflow](./production-deployment.md). **The Firestore rules must be live before the
web app**, because older rules reject the new fields. Then check it with two throwaway accounts, in two browsers:

1. Coach: **More → My athletes → Invite athlete**, and copy the link.
2. Athlete: open the link, create an account, enter a name and accept.
3. Coach: add a goal, a max, training days and a plan that starts today, and turn on automatic shift.
4. Athlete: reload. Home shows today's session and it starts with no other step.
5. Plan a session for today that you leave undone. Tomorrow, open the app as the athlete: the session has moved. **I did it**
   puts it back.
6. Athlete: **Coach Preferences → Coach → Remove access**. The coach's next action shows "Access ended".

Use invented data only, and delete both accounts afterwards.

## Invite

Send the link privately. It works once, for 7 days, and gives no access by itself: the athlete has to sign in and accept.
Cancel a link that went to the wrong person under **My athletes**. Once used, a link shows nobody else who accepted it.

## Set up

Open the athlete and work through the tabs.

- **Setup:** goals, maxes, session length, training days, equipment, injuries, automatic shift.
- **Plan:** create a plan, or paste plan JSON. Publishing takes effect today, or tomorrow if they have already started a
  session today.
- **Training:** what they did, read-only, and **Copy weekly export for AI**.

"Ask them to open the app once" means the account has no settings yet. They are created when the athlete first opens the app.

## When sessions are missed

With automatic shift on, missed sessions move when the **athlete opens the app**; there is no background job. The plan pauses after
7 days of missed training, when a session would land on or after an event, or when the plan would finish more than 14 days late. The list then shows
"Plan paused, needs you". Use **Restart from** on the Plan tab, or edit the plan.

## When something cannot be read

If the athlete's app says that the plan, settings or a goal cannot be read, ask the athlete to use the remove, reset or delete
button shown there. A coach cannot do this for them.

## Remove

Either side can end access at any time. It stops immediately, and the plan stays in the athlete's account. Coaching again needs a new invite.

## Rolling back

Restore the previous web app and **keep the new rules**. No data migration is needed. Until the new version returns, nothing shifts
automatically, coaches have no screen, and sessions moved past the plan's last week are not shown.

# ADR-094: Slow groups hold at most 80% of a tenant's in-flight cap

**Status:** Proposed

> A command that calls slow services declares `limitedSlots`. Its groups together hold at most 80%
> of a tenant's in-flight cap. The other 20% stays free for the tenant's other work, such as
> processing its traces. Evaluation runs are the first to declare it.

## Context

The tenant in-flight cap (`tenant-soft-cap.feature`, 50 by default) counts every group alike. A
judge call takes seconds to minutes, a trace takes milliseconds. When a project had more than 50
evaluations waiting, they held all 50 slots, and a new trace waited in the same line behind the
whole backlog: about nine minutes in a load test on a self-hosted install. The project's
traces looked lost until the evaluations ended.

## Decision

1. **The command says it is slow.** `limitedSlots: true` on the command. Eventing turns it into a
   group prefix (`command/evaluation:`) that the queue definition passes to each claim. The queue
   itself knows no evaluation. With `serializeByAggregate` the aggregate's commands share one
   group, so all of them are held to the share.
2. **A fixed 80%.** The share follows the live cap, whether static or the fair-dispatch level, and
   is rounded down. A cap of 0 has no share and a cap of 1 is not split, so both keep their
   meaning. There is no setting: a larger `LANGWATCH_DISPATCH_TENANT_CAP` enlarges both parts.
3. **Only the slow side is limited.** The rest may use the whole cap. When it does, evaluations
   wait for the next free slot, as they did before.
4. **Two counts.** `tenant_active_z:<tenant>` still counts every running group.
   `tenant_active_z:<tenant>~limited` counts the limited ones too. Both are sorted sets scored by
   expiry, so both free the slot of a worker that died.
5. **Two parked sets.** Limited groups over their share wait in `parked:<tenant>~limited`. In one
   set, a freed slot could only be given to a trace by walking past every waiting evaluation.
   With two, the oldest group that has room is at the head of one of them.
6. **Idle slots.** With a global budget, idle slots still go to groups over the cap. Limited ones
   take them up to 80% of the budget, and only after the tenant's other groups. Limited groups past
   their share never count against the part kept for the rest.

## Old and new workers together

The key names are chosen for the previous release, which knows neither set.

- It reads `<tenant>~limited` in `parked-tenants` as one more tenant. Its two-second reconcile
  moves those groups back to ready, up to the cap each time, and dispatches them. After a rollback
  the second parked set empties this way and nothing has to be run by hand.
- Each limited parked group also carries a `lane-parked-groups` mark. The previous release reads
  that mark before it lets a group's keys expire or its stranded-group task deletes them.
- It never releases the mark. A current worker clears it when it claims the group. After a rollback
  a few bytes per group that waited at that moment stay in the hash, and they delete nothing.
- While both releases run, the previous one counts evaluations in the total only. The share is
  exact once every worker is new.

## Consequences

- An evaluation backlog limited by slots drains slower: 40 at a time instead of 50, so nine minutes
  become about eleven. A backlog limited by the evaluators' own CPU takes as long as before.
- Every reader of the parked set reads both: the backlog bound, the fair-dispatch level, pauses, the
  stranded-group task, the parked gauge, and the ops queue pages.
- Scheduled evaluations run through a command of their own and are not limited.

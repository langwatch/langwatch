# ADR-094: Slow groups hold at most 80% of a tenant's in-flight cap

**Status:** Proposed

> A command that calls slow services declares `limitedSlots`. Its groups together hold at most 80%
> of a tenant's in-flight cap. The other 20% stays free for the tenant's other work, such as
> processing its traces. Evaluation runs are the first to declare it. The jobs they leave behind
> count in the same 80% and take a free slot of it before a new evaluation starts.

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
6. **What slow work leaves behind counts too.** An evaluation's result is folded, recorded on its
   trace and read by automations: about ten short jobs. In a load test with the evaluations limited
   and these jobs not, new traces of a project with a backlog still waited 146 s at the median. The
   jobs filled the free part. They now declare `limitedSlots: "first"` and count in the same 80%.
7. **They go before new evaluations.** Otherwise results come late, and the jobs left behind grow
   with the backlog. They wait in the limited parked set with `1e13` taken off their score, which
   puts them ahead of every evaluation. While one of them waits, no evaluation of that project
   starts. A completed job restores one limited group, not as many as there is room for: a restored
   group is not counted until it is claimed, so a burst of completions would let evaluations past
   the jobs it left. For the same reason they keep that score in `ready` until a claim: the next
   completion or the two-second reconcile may restore an older evaluation beside them. In `ready`
   they also go before the groups of other projects, up to 80% of their own project's cap. A cap of
   0 gives them their due time back.
8. **Idle slots.** With a global budget, idle slots still go to groups over the cap. Limited ones
   take them up to 80% of the budget, and only after the tenant's other groups. Limited groups past
   their share never count against the part kept for the rest.

## Why this cannot lock up

- An evaluation never waits for its own follow-up jobs while it holds a slot. The command returns
  its events, eventing stores them and queues the jobs, and the slot is free again.
- A follow-up job that waits for another one, as recording an outcome waits for the evaluation's
  stored run, is retried later. A retry gives its slot back for that time.
- Each evaluation leaves a fixed number of follow-up jobs, and they start no evaluation of their own
  except the ones a member set to run after another. So the waiting jobs always run out, and new
  evaluations start again.

## Why not keep slots for traces instead

Marking trace intake and keeping 20% for it was considered. The queue would still need the second
count and the second parked set, now for the marked kind, and every lane that is neither (Langy,
experiments, simulations) would be limited to 80%. Follow-up jobs would still wait behind older
evaluations, so the order inside the share would have to be built as well.

## Old and new workers together

The key names are chosen for the previous release, which knows neither set.

- It reads `<tenant>~limited` in `parked-tenants` as one more tenant. Its two-second reconcile
  moves those groups back to ready, up to the cap each time, and dispatches them. After a rollback
  the second parked set empties this way and nothing has to be run by hand.
- Each limited parked group also carries a `lane-parked-groups` mark. The previous release reads
  that mark before it lets a group's keys expire or its stranded-group task deletes them.
- It does not know that a group waits in the second set, so a job it stages also puts the group back
  in ready. A current worker that claims such a group takes it out of the set with its mark. If jobs
  are left, the group is parked again and marked again, so its keys never expire while it waits.
- A follow-up job it restores has a score far in the past, so it runs at once.
- It never releases the mark. A current worker clears it when it claims the group. After a rollback
  a few bytes per group that waited at that moment stay in the hash, and they delete nothing.
- While both releases run, the previous one counts evaluations in the total only. The share is
  exact once every worker is new.

## Consequences

- An evaluation backlog limited by slots drains slower: 40 at a time instead of 50, so nine minutes
  become about eleven. A backlog limited by the evaluators' own CPU takes as long as before.
- Every reader of the parked set reads both: the backlog bound, the fair-dispatch level, pauses, the
  stranded-group task, the parked gauge, and the ops queue pages.
- A scheduled evaluation reads its period through a command of its own, one job for each evaluation,
  which is not limited. The evaluations it sends are limited like all others. The daily checks of an
  evaluation call a model themselves, so their command is limited, in a group of its own.
- Limited by group, not by event: the folds of a trace run the outcome event of an evaluation in the
  same groups as its spans, so that part still uses the slots of trace intake. The usage meter
  counts spans and evaluations in the same groups and is not limited either.
- When the project's default topic evaluation finds a topic, it sends an `assignTopic` command to
  the trace. Topic clustering sends the same command, so it is not limited: a share would hold
  clustering back as well.
- The free 20% needs a free worker slot. Enough projects with a backlog can fill a worker together;
  more replicas or the fair-dispatch budget solve that, not this share.
- An evaluation that is reported by an SDK leaves the same jobs and is held to the same share.

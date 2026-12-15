# Blocked groups and the dead-letter queue

> **Why this exists**: a group-queue group whose job has spent its retries, or
> failed with a non-retryable error, is **blocked**: the failed job is put back
> at the head of its group and every later job of that group waits behind it.
> Nothing expires a blocked group, retries it or pages anyone on its own
> (`packages/group-queue/src/groupQueue.ts`: "A blocked group stays blocked
> until an operator acts"). Groups have sat blocked
> unnoticed for weeks. This page is how to find them, read why, and pick the right
> action.

## What a block holds up

A group is one aggregate's ordered work in one queue (for event sourcing, one
aggregate's projection, command or subscriber jobs, under `{event-sourcing/jobs}`).
While it is blocked:

- the failed job and every job staged after it for that group do not run;
- other groups, other tenants and other aggregates are not affected;
- the group's keys are kept (their safety-net TTL is cleared), so nothing is
  lost while it waits, and nothing moves either.

So a blocked projection shows stale data for that one aggregate; a blocked
command or subscriber means a side effect (a write, a mail, a retention change)
has not happened yet.

## Find them

### The gauges

| Metric                               | What it says                                                                                                            | Query                                                                                                                                                    |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `gq_oldest_blocked_age_milliseconds` | How long the longest-blocked group has waited, by `queue_name`, `pipeline_name`, `job_type`, `job_name` of its head job | `max by (queue_name) (gq_oldest_blocked_age_milliseconds)`; per job: `max by (queue_name, pipeline_name, job_name) (gq_oldest_blocked_age_milliseconds)` |
| `gq_blocked_groups`                  | How many groups are blocked, same labels                                                                                | `max by (queue_name) (sum by (queue_name, instance) (gq_blocked_groups))`                                                                                |
| `gq_groups_blocked_total`            | Blocks as they happen                                                                                                   | `sum by (queue_name, pipeline_name, job_name) (increase(gq_groups_blocked_total[1h]))`                                                                   |
| `gq_groups_poison_parked_total`      | Blocks by the claim-side poison guard (`reason`: `claim_strikes`, `oversized_payload`, `failure_streak`)                | `sum by (queue_name, reason) (increase(gq_groups_poison_parked_total[1h]))`                                                                              |

Every worker publishes the same shared values, so never take a bare `sum` of a
blocked gauge: an age is maxed, a count is summed per instance and then maxed.

The age counts from when the group was blocked (`blockedAt`, Redis time, on the
group's error record). A group blocked before that field existed reads from its
blocked job's own time instead (or its head job's score), which is never later
than the block: those ages read a little high, never low. A count that stays
flat while the age climbs is the signature of groups nobody is handling.

### The logs

Every block logs once at error level, with `queueName`, `groupId` and the error:

- `Group blocked after exhausted retries, job re-staged` (retries spent, or a
  non-retryable error); the handler's own stack is in `handlerStack` when the
  quarantine breaker wrapped it;
- `Poison guard parked group into the blocked set` (the job kept killing its
  worker, or its payload is over the decode cap), with `reason` and
  `lastOwnerState`.

### The Ops pages

- **`/ops/event-sourcing`** (Overview): the blocked card groups blocked groups
  by error pattern and pipeline, with sample groups and the actions below.
  Open a group to read its jobs, its error message and stack.
- **`/ops/event-sourcing/dead-letters`**: groups already moved to the
  dead-letter queue (DLQ), filterable by group, pipeline or error.

The error record's `timestamp` field is the blocked job's own ready score (the
event's time), not when the group failed.

## Decide

Read the error first. Then:

| The cause is                                                                   | Do                                                                                                                     | Why                                                  |
| ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| Fixed by a deploy that is now live, or transient (a store was down, a timeout) | **Canary Unblock** a few, watch them, then **Unblock All** (or **Retry now** per group)                                | The jobs are good; they only need another run        |
| A code bug not yet fixed                                                       | Leave it blocked, or **Move to DLQ** if the block itself is doing harm (see the DLQ rules below)                       | An unblock re-runs the same failure and blocks again |
| One poisoned job in an otherwise healthy group                                 | Read it first; if the job can never succeed and losing it is acceptable, **Drain Group** (projections only, see below) | Drain deletes every staged job of the group          |
| A job that must not be lost and will not succeed soon                          | Leave it blocked, page its owner                                                                                       | Blocked keeps the work; the DLQ expires it           |

### Known causes

- **A trace id that is empty or only NUL bytes** (groups on a `trace:`
  aggregate whose error names a blank or missing trace id, across several
  trace, automation, evaluation and experiment jobs at once): the work
  addresses no trace and can never succeed. Once langwatch/langwatch#10606
  lands, new events like this are skipped instead of blocking; the groups
  already blocked can be moved to the DLQ.
- **A retention raise waiting on a rewrite still running**: see
  [Never dead-letter these](#never-dead-letter-these).

### The actions

All are on the Ops pages and need the `ops:manage` platform permission. Group-wide and
bulk actions are audited.

| Action (UI)                   | Procedure                                                                                                           | What it does                                                                                                                                    |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Retry now                     | `ops.retryBlocked`                                                                                                  | Unblocks one group (the same as `unblockGroup`): clears its error, retry chain, failure streak and claim strikes, puts it back in the ready set |
| Unblock All                   | `ops.unblockAll`                                                                                                    | The same, for every blocked group of the queue                                                                                                  |
| Canary Unblock                | `ops.canaryUnblock` (`count` 1 to 100, default 5, optional `pipelineFilter`)                                        | Unblocks a random sample; the rest stay blocked                                                                                                 |
| Drain Group                   | `ops.drainGroup`                                                                                                    | **Deletes** the group's staged jobs and clears its state. Not recoverable from the queue                                                        |
| Move to DLQ / Move All to DLQ | `ops.moveToDlq`, `ops.moveAllBlockedToDlq` (`pipelineFilter`, `errorFilter`; preview with `drainAllBlockedPreview`) | Moves the group's jobs to the DLQ and frees the group: later jobs for the same aggregate run without the failed one                             |
| Redrive                       | `ops.replayFromDlq`, `ops.redriveManyFromDlq` (explicit group ids)                                                  | Puts dead-lettered jobs back on their live group and wakes dispatch                                                                             |
| Canary Redrive                | `ops.canaryRedrive` (`count`, `pipelineFilter`)                                                                     | Redrives a random sample                                                                                                                        |
| Discard                       | `ops.discardManyFromDlq` (explicit group ids)                                                                       | **Deletes** the dead-lettered jobs for good; the audit row is the only trace                                                                    |

### Canary first

Never unblock or redrive a whole queue first. Run the canary (5 groups, the
pipeline filter set to the failing pipeline), then within a few minutes check:

1. the canary groups do not reappear blocked (`gq_groups_blocked_total` for that
   job stays flat, the blocked card's sample does not show them again);
2. the worker logs show the jobs completing, not `Group blocked after exhausted
retries`.

Only then run the bulk action. If the canary re-blocks, stop: the cause is not
fixed.

## Never dead-letter these

The DLQ is not storage. Dead-lettered jobs **expire after 7 days**
(`DLQ_TTL_SECONDS` in `packages/group-queue/src/deadLetter.ts`) and a discard
is immediate. Moving a group to the DLQ also lets later jobs of the same
aggregate run **without** the failed one, out of order.

- **Retention raises** (`data_retention_extension` pipeline, job
  `applyRetentionExtension`): a raise that never applies leaves the old, shorter
  retention in force, and that period deletes the customer's rows early. Fix
  the cause and unblock; never move to the DLQ, never drain, never discard.
  Once langwatch/langwatch#10607 lands, a raise that waits on a rewrite still
  running re-stages without spending an attempt, so it should no longer block on
  that.
- **Commands and subscribers** in general (`job_type` other than a projection):
  their job is the only copy of the work. A replay of the event log does not
  re-run them (`gq_retry_encode_failures_total` notes the same for subscribers).
  Dead-letter only when the work is truly unwanted, and redrive within the 7
  days.
- **Billing, credits and deletion work**: dead-lettering skips a charge, a grant
  or an erase.

Projections (folds and maps) are the safe case: their state can be rebuilt
from the event log with a projection replay (`ops.startReplay`, see
`analytics-rollup-replay.md` for the shape), so a dead-lettered or drained
projection job can be made whole later.

## After the action

- `max by (queue_name) (gq_oldest_blocked_age_milliseconds)` drops to the next
  oldest group (0 when none is left);
- `gq_blocked_groups` drops by the groups handled;
- the DLQ page shows anything moved, and its count falls as redrives run.

If the age does not fall after an unblock, the group re-blocked: read its new
error.

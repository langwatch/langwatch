# ADR-093: A tenant's parked backlog is bounded at staging; refused sends wait in the outbox

**Status:** Proposed

> A fresh send that would open a **new group** for a tenant whose **parked groups** on the queue
> reached a bound (default 20000) is refused whole by the staging script. Nothing is written.
> The send answers `TenantBacklogFullError` (retryable, 30 s). Eventing keeps the refused work in
> the **Postgres hand-off outbox** and stages it again later, so Redis stays bounded and no data
> is lost.

## Context

The tenant in-flight cap (`tenant-soft-cap.feature`) parks a tenant's groups past its cap in
`parked:<tenant>`, so other tenants still dispatch. Parking bounds dispatch, not memory. When a
project bulk imported tens of thousands of traces, one queue held about 76k parked groups (194k
Redis keys) for that project. Shared Redis ran out of memory and online evaluations of other
projects were delayed.

## Decision

1. **Count what is already kept.** The bound reads `ZCARD parked:<tenant>`, which dispatch already
   maintains. No new counter can drift. A tenant under its in-flight cap parks nothing, and its
   groups are dispatched rather than held.
2. **Refuse only new groups.** A job for a group that has jobs, is claimed or is blocked is always
   staged, and so is a job its dedup key squashes. Work in flight keeps its per-group order, and the bound cannot strand a running group.
3. **Only fresh sends ask.** `send`, `sendBatch` and `sendEach` pass the bound. Retry restages,
   redrives and claim restages never do, so the bound never loses a job the queue already holds.
   `sendBatch` is refused whole because its callers treat a batch as one hand-off. `sendEach`
   refuses only the jobs that would open a new group.
4. **Refuse, then shed to the outbox.** The other option was a slower Redis lane. That still
   writes the backlog to the Redis that is full. The hand-off outbox in Postgres already keeps
   sends refused by a finished drain, and an event lane whose send failed is re-driven from the
   event log. A backlog refusal takes the same path. `withCommandHandoff` records refused commands,
   lane hand-offs record failed lanes, and the outbox re-sends each row with backoff, at least the
   30 s the refusal names, until the tenant's backlog drains below the bound. A backlog refusal
   hands back the delivery attempt it took, so a long backlog never retires a row as dead.
5. **Owed work is exempt.** A send marked `exemptFromBacklogBound` is never refused. The refold
   lane an erasure uses sets it, so an erasure that already deleted events always finishes.
6. **Operator setting.** `LANGWATCH_DISPATCH_TENANT_BACKLOG_BOUND`: absent keeps 20000, and `0`
   turns the bound off.

## Consequences

- The bound is an admission threshold on parked groups, not a cap on Redis memory: past it a
  tenant opens no new group. Groups already in the ready set and more jobs in a group the tenant
  already holds stay outside it. Parking is what holds a heavy tenant's backlog, so this covers
  the case that filled Redis.
- A tenant past the bound moves its overflow to Postgres outbox rows. Those rows re-drive in
  order of arrival, so a refused group may stage after a later send that found room.
- Callers outside eventing that send without a hand-off see the retryable error and must keep the
  work themselves.

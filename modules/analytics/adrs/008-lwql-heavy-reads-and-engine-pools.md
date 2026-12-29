# ADR-008: Heavy LangWatchQL reads finish under a ceiling sized to the time budget, and engine-table pools cover a statement that names a table twice

**Date:** 2026-12-03

**Status:** Accepted.

## Context

Two production findings on `POST /api/v1/query`:

1. A heavy statement over `spans` (a trace-id CTE, a span-name CTE with a regex on the captured input,
   a second span-name CTE reading the captured output, then `arrayJoin`, `extract` and `quantiles`) was
   refused with code 307 after 4.1 s, having read 9.32 GiB against a 10^10 byte ceiling. Its memory was
   858 MiB. The shipped time cap is 60 s.
2. Statements over PostgreSQL-backed tables failed with code 614 after exactly 10 s or 20 s, in a burst
   from one tenant, with PostgreSQL itself healthy. Every engine table was created with
   `postgresql_connection_pool_size = 2`.

## Findings

**Reads.** The span view deduplicates with `FINAL`, and the captured input and output are keys of the
`SpanAttributes` map, so any statement reading either reads the whole map. Measured on 25.8.33.6
(1.6M synthetic spans, 3.1 GiB, one tenant, spans spread over 15 names, the first CTE shape above):

| Read of `spans`                     | Bytes read |
| ----------------------------------- | ---------- |
| `FINAL` (shipped)                   | 3240 MiB   |
| `FINAL` with PREWHERE moved past it | 3240 MiB   |
| no dedup (the floor of any rewrite) | 3109 MiB   |
| in-tuple dedup with a time bound    | 3181 MiB   |
| `LIMIT 1 BY` (latest-in-order)      | 3910 MiB   |

PREWHERE and the `SpanName` set index (already present) skip a granule only when no row in it matches. A
granule holds 8192 rows of several hundred traces and the table is sorted by trace, so a span name that
is 1 % of rows still touches 99.97 % of granules. No dedup strategy changes that, so the view is not the
amplifier and a rewrite of it would not have saved this statement. Reading fewer bytes needs a physical
layout change (a content column of its own), which is a migration and a backfill, out of scope here.

**Pools.** Reproduced against a local ClickHouse and PostgreSQL. A statement that names one engine table
twice holds two of its connections for its whole run. With a pool of two, four such statements at once
each hold one and wait for another: two failed with 614 after 10 s and 20 s, the other two succeeded
after 12 s and 24 s, once the failures freed connections. Ten plain single-reference statements at
once, or forty queued, never failed. The 10 s is the pool's 5 s wait, tried twice. A pool of 20 with
auto-close ran ten concurrent two-reference statements in 1.9 s with no queueing. That the failing production
statement named its table twice is inferred from this reproduction, not read from its text.

## Decision

1. **Raise the byte ceiling to 30 GB, keep everything else.** The ceiling stands in for work the time cap
   already bounds: the refused statement read at 2.3 GiB/s on four threads, so 30 GB is about 13 s of the
   60 s cap, and the row ceiling, memory cap, thread cap and per-identity concurrency are untouched. The
   previous 10 GB bound a statement at 4 s. A statement past the new ceiling still fails fast with
   `query_scan_limit_exceeded`, whose remediation now names the captured input and output columns first.
   The statement that was refused read 858 MiB at its point of failure against the 1 GB memory cap, so
   the heaviest of these may now fail with `query_memory_exceeded` instead; that error is coded too.
2. **Not chunked.** Slicing a time range (or trace hash) is exact only for mergeable aggregates over
   independent rows. The refused statement joins CTEs on the trace, takes quantiles and deduplicates, and
   a trace straddles any time slice. A rewriter that proves which statements slice safely and refuses the
   rest is a separate piece of work; the evidence here does not need it.
3. **Pool of two per statement at the cap, closed on release.** `DEFAULT_POSTGRES_ENGINE_POOL_SIZE` is
   `2 x maxConcurrentQueriesForUser` (20): at the cap every statement can hold both connections of a
   table it names twice, so none waits on another. (A first version used cap plus one, which only lets
   one statement finish its second acquisition; the rest queue behind it, 7.3 s for ten 0.9 s statements
   against 1.9 s at 20, and fail with 614 if the running one outlasts the pool wait.)
   `postgresql_connection_pool_auto_close_connection = 1` closes a connection when a statement releases
   it, so the larger pool holds no idle connections (measured: 11 retained after a burst without it, none
   with it; no latency change locally). A statement naming a table three times at the cap can still wait.
4. **Rolling migration.** The pool size joins the credential fingerprint, so every engine table built on
   the old pool reads as stale and the next provision converge rebuilds it (`CREATE OR REPLACE`).
5. **The reader role's cap is the in-flight demand.** With auto-close, the demand is replicas times the
   concurrency cap times the references one statement is sized for: `2 x 10 x 8 + 3 = 163`, where the
   old derivation (85 tables x 2 + 3) gave 173. Sizing by pools (85 x 20) would have asked for 1,703.
6. **A 614 is a retryable `lwql_source_unavailable` (503), not an unknown error.** No executor retry: a
   614 has already waited 10 s, and another attempt would double the latency of a statement the caller
   can retry as cheaply. One 614 is different: PostgreSQL's "too many connections for role", which it
   sends at once when the login is at its `CONNECTION LIMIT`. The executor sends that statement again, at
   most 8 times and within 6 s, and then reports `lwql_busy`.
7. **The login's `CONNECTION LIMIT` protects PostgreSQL, not the pools.** On a private server every
   statement also reads the project keys from PostgreSQL, except with a local key map (ADR-200).
   Measured at the same time: 1 connection for a
   traces query, 2 to 3 for one PostgreSQL dataset, 5 for two joined, 7 for three. A statement holds a
   connection while it asks for the next, so a small pool makes it wait for itself: with 2 for the
   project keys, each join of two datasets failed after 10 s, also alone. The pools stay at 20 and a
   managed server's login gets a low limit: 30 for a placement, 15 for one organization.

## Consequences

- **Rolling deploy.** A worker still on the old code computes the stamp without the pool size, so its
  periodic converge reads the rebuilt tables as stale and rebuilds them with a pool of 2, and old and
  new workers can take turns until the old ones are gone. The pool size only holds once the rollout has
  finished; it is not a data risk, and a rebuild is `CREATE OR REPLACE`.
- **Where the sizing numbers come from.** The pool covers two references to a table at the cap. The role
  cap uses 8 references per statement, a chosen figure for the widest statements seen, and 2 replicas, as
  run in production today; neither is read from deployment config yet, and a statement past 8 tables, or
  a deployment with more replicas, needs both raised. Enforcing a reference count in validation would
  change which statements are accepted, so it is left for its own change.

- The deployed ClickHouse profile and reader role are owned by infrastructure: the 30 GB ceiling and the
  role's connection limit must be rolled there too. Check PostgreSQL `max_connections` has room for 163
  from this role beside the application's own pools before the role limit is raised.
- Raising the ceiling trades a hard stop at 10 GB for the 60 s cap as the real bound on a heavy statement.
- A later layout change (content columns of their own on `stored_spans`) is the way to cut the bytes.

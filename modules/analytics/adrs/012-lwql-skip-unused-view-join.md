# ADR-012: A statement that reads no joined column of a view is sent to the view's unjoined twin

**Date:** 2026-12-23

**Status:** Accepted.

## Context

`coding_session_events` takes `Attributes` from a `LEFT JOIN` with the session's declarations
(ADR-005). ClickHouse runs a view's join on every read, also when the statement reads no column
that comes from it, and the completeness report behind each widget reads the view once more. In a
benchmark over a million events the join was about 80% of a widget's CPU, most of it for statements
that never name `Attributes`.

## Decision

1. **An unjoined twin.** A view whose join is `LEFT` and carries `matchesAtMostOneRow` gets a twin,
   `<view>__unjoined`: the same definition without the join and without the columns read through it.
   It is a plain view with no parameter. It needs no floored twin, because `FINAL` over a sort key
   that holds the time column keeps the caller's own bound.
2. **The walk decides.** The validator records every name a statement writes, whole. The join stays
   for the whole statement when any part of any name is a joined column, when any block reads a
   column set, or when the view's row is named as a value. One answer for all reads of a view covers
   aliases, subqueries, `WITH`, `UNION` and a view read twice, at the cost of keeping some joins
   nothing needs. The decision is taken before the member windows add their own `SELECT *`.
3. **Names keep resolving.** The twin is read under the name the statement wrote. Where that cannot
   hold (`db.view.column`, a `WITH` or `SELECT` alias spelt like the view, a quoted view name,
   columns named by position, two sources of one `FROM` under the view's name), the statement is
   sent as written. So is one with the word `NATURAL`, whose join matches on every shared column.
4. **The completeness report follows the same rule**, over the walk of its own SQL.
5. **A missing twin costs one refused try.** Until it is provisioned and granted, the statement is
   answered with its join, as a missing floored twin is (ADR-005).

## Why the rows are the same

A `LEFT JOIN` keeps every left row, and repeats one only when it matches several right rows. The
relation holds one row per declaration, grouped by `(TenantId, SessionId)`, and the `ON` equates
both. Within a session the declarations are sorted by time. A start is its declaration's own time,
or an earlier prompt that is later than the previous declaration, so starts never decrease. Each
`Until` is the next start and the `ON` is `TimeUnixMs <= row < Until`, so the intervals are disjoint
and a row is in at most one. Declarations at one instant, or one delivered twice, give an empty
interval, which matches nothing. A twin's bound only removes intervals.

## Consequences

- `coding_tool_results` keeps its join: a trace can hold many request bodies, so its join can
  repeat a row. No other catalog view joins.
- The tenant boundary does not move. The twin is `SQL SECURITY INVOKER` over a table that already
  has its row policy and column grant, it is absent from the catalogue, so no caller can name it, and
  gated columns are refused before the rewrite.
- The twin is a new granted view, listed in `lwql-unfiltered-views.txt`. The blocking step
  `analytics:reprovision-lwql-session-events-unjoined-twin` creates it on upgrade. A server whose
  grants are rendered into its config reads it once the config is rendered from this image.
- A change to a joined view's other columns reaches both statements from one definition.

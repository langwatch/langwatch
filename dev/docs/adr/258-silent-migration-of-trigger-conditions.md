# ADR-258: Old trigger conditions move onto statements only where they prove equal

**Date:** 2026-12-18

**Status:** Accepted

> A trace automation's old condition (`filterQuery` or the legacy `filters` document) gets a `Trigger.query` only when the statement it translates to **matches the same traces**: its plan runs fully in memory and the filter the plan derives parses to **the same tree** as the original. Everything else keeps its old path, with the reason recorded on the row and listed on the Ops Upgrades page. The old columns are never cleared.

## Context

Automations now hold one LangWatchQL statement (`Trigger.query`, its `matchPlan`, trigger-query.feature). Every automation saved before that still holds a filter-language `filterQuery` or a legacy `filters` document and runs on the legacy matcher. Customers should not have to rewrite them, and a statement that matches a different set of traces would fire alerts nobody configured, or stop firing ones they did.

The two sides do not read every filter the same way. The plan path hands the matcher the trace's spans, the legacy filter-query path does not. Monitor's vocabulary turns statement conditions back into the filter language only for some fields (no `OR`, `NOT`, ranges, origin or user). Legacy fields such as `traces.error` have no filter-language field with equal semantics.

## Decision

1. **Translate through trace.** `TraceApi.translateLegacyFiltersToQuery` turns a legacy document into the filter language where each field reads a trace the same way (attributes for user, customer, thread and origin; topic, subtopic, model); a differential test runs both matchers over the same traces. `TraceApi.compileLangWatchQLTraceConditions` compiles each top-level conjunct of a filter into one inlined WHERE condition over the `traces` view, an evaluator group into one `evaluations` subquery. Automation joins them into `SELECT TraceId FROM traces WHERE c1 AND c2 ...`.
2. **The proof.** A trace automation adopts the statement only when all of these hold, in order, else it is kept with the first reason that failed:
   - exactly one old condition is set (`both_conditions`, `no_condition`); a legacy document translates (`legacy_field`);
   - the filter reads no span field (`span_fields`), since the old path matches without spans;
   - trace compiles every conjunct (`unsupported_field`, `refused_filter`);
   - analytics accepts the statement and the plan derives (`statement_refused`);
   - the plan is a rows plan that runs in memory (`needs_clickhouse`);
   - the plan's `traceFilter` exists and `TraceApi.sameTraceFilterTree` says it parses to the same canonical tree as the original (`no_round_trip`). The tree keeps the matcher's semantics: evaluator scopes, parentheses that hoist a scope, and order-free `AND`/`OR`; both sides must also pass the matcher's own translation.
     Graph alerts stay on their series (`graph_alert`) until a value-statement converter proves the value over the last window equal to `AnalyticsApi.getTimeseries`; the service takes one behind `TriggerGraphAlertConverter`.
3. **Storage.** `Trigger.queryMigration` (nullable jsonb, migration `20261218020000_trigger_query_migration`) records `{version, status, reason, field, checkedAt, source}`, where `source` is a stable JSON of the old condition. Only an adopted row gets `query` and `matchPlan`. `filterQuery` and `filters` are left as they are, so the legacy path is always one step back.
4. **The step.** `automation:triggers-to-queries` is a background data step, after `automation:unwrap-trigger-json-text`, with `needsOldWritersGone`: an older image edits the filter without the statement. It pages every project's live, non-report automations by id (an authored statement, a query with no decision, is never read), checkpoints after each page, writes nothing on a dry run, and skips a row decided on its current condition by this version. Each write is guarded on the condition and statement it read, so a save that lands meanwhile wins and the row is counted `changed`.
5. **Where the rest is listed.** The step report on the Ops Upgrades step detail carries counts `byReason` and `keptOnOldPath` (project, automation, reason, field; first 500). Every row also holds its own decision in `queryMigration`.
6. **The runtime guard.** A migrated statement whose `source` no longer equals the row's old condition runs on the legacy path (`triggerQueryIsCurrent`), so an edit by any writer never fires by a stale statement.
7. **Translate on write.** REST, MCP and CLI keep accepting `filterQuery` and `filters`. With the trigger query flag on, a save that states them also stores the statement and decision through the same proof; with it off, or when deciding fails, the save keeps today's columns and clears a migrated statement. An authored statement still stands alone and a stated filter replaces it.

## Consequences

- Equality is proven per automation, not assumed per field, so adopted automations fire on the same traces as before; anything unproven behaves exactly as today.
- Raising `TRIGGER_QUERY_MIGRATION_VERSION` makes the step decide every row again, which is how a wider proof (OR, ranges, graph alerts) reaches rows kept back today.
- The old columns and the legacy matcher stay until a later operator step retires them.

Specs: `modules/automation/specs/trigger-query-migration.feature`, `modules/trace/specs/trace-filter-statement-migration.feature`.

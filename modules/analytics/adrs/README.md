# Analytics architecture decisions

- [ADR-001: Analytics timeseries and LangWatchQL web boundary](./001-analytics-timeseries-boundary.md)
- [ADR-002: LangWatchQL chart runtime without eval](./002-lwql-chart-runtime-without-eval.md)
- [ADR-003: A LangWatchQL statement counts the trace origins it reads from a reserved parameter](./003-lwql-sources-parameter.md)
- [ADR-004: Stock widget queries read typed columns, never a map, and hash only the small side](./004-stock-widgets-read-no-map.md)
- [ADR-005: A read bounded below on evaluation_metrics.OccurredAt deduplicates only from that bound](./005-evaluation-metrics-dedup-floor.md)
- [ADR-006: The views the stock widgets read keep each row's latest version without FINAL, over columns the projections write](./006-stock-widget-views-latest-in-order.md)
- [ADR-007: A view over a retraction-pair projection keeps the rows whose signs sum above zero](./007-settled-dedup-for-retraction-pair-projections.md)
- [ADR-008: Heavy LangWatchQL reads finish under a ceiling sized to the time budget, and engine-table pools cover a statement that names a table twice](./008-lwql-heavy-reads-and-engine-pools.md)
- [ADR-009: Stock widgets count distinct traces exactly through a grouping that can spill, and up-loops no longer gathers its repeats](./009-exact-distinct-counts-through-a-spilling-grouping.md)
- [ADR-010: A read of a whole-history view needs a lower bound its scan can use, and a limit refusal says which views it read](./010-lwql-required-time-window.md)
- [ADR-011: The conversations view groups trace_analytics by conversation, and a page names the conversations it reads](./011-conversations-view.md)
- [ADR-012: A statement that reads no joined column of a view is sent to the view's unjoined twin](./012-lwql-skip-unused-view-join.md)

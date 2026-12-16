/**
 * The stock cost queries that summed every `trace_metrics` row of a trace before tasks#1125 and
 * now take its cost from its first row in their window, grouped by trace (analytics ADR-004).
 */
export const COST_COUNTED_ONCE = [
  "spend/main",
  "cost-by-model/spend",
  "voice-cost-per-call/total",
  "voice-cost-per-call/trend",
  "ext-cost-per-doc/trend",
  "ext-cost-per-doc/halves",
  "fd-cost-efficiency/summary",
  "ck-kpis/spend",
  "ck-status/main",
  "cost-verdict/spend",
  "cost-verdict/month",
  "cost-by-source/main",
  "cost-waste/main",
  "ship-rollout/traffic",
] as const;

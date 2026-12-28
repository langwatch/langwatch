/**
 * The rule an alert on a query's value fires by, stored in the trigger's actionParams beside its
 * delivery: the same `operator`, `threshold` and `timePeriod` keys a graph alert stores, plus
 * `minResults` and `cooldownMinutes`. Spec: specs/trigger-query-value-alerts.feature.
 */
import type { Named } from "@langwatch/module";
import { z } from "zod";

import { graphAlertOperatorSchema } from "./graph-alert.ts";

/** A value made of fewer results than this never fires, when the statement returns `n`. */
export const VALUE_ALERT_DEFAULT_MIN_RESULTS = 20;
/** Minutes a resolved incident waits before the same group can open another one. */
export const VALUE_ALERT_DEFAULT_COOLDOWN_MINUTES = 60;
/** Groups one check may return; more is skipped as `result_too_large`. */
export const VALUE_ALERT_MAX_GROUPS = 50;
/** Value alerts one project may hold (actions.md 6.10). */
export const VALUE_ALERT_PROJECT_LIMIT = 25;
/** The longest window a value alert reads, in minutes: seven days. */
export const VALUE_ALERT_MAX_WINDOW_MINUTES = 10_080;

/** What a batch alert reads from a settled window of a batch-level online evaluation. */
export const BATCH_ALERT_METRICS = ["pass_rate", "average_score", "judged", "stopped"] as const;
export const batchAlertMetricSchema = z.enum(BATCH_ALERT_METRICS);
export type BatchAlertMetric = z.infer<typeof batchAlertMetricSchema>;

const ruleFields = {
  operator: graphAlertOperatorSchema.describe("How the value compares to the threshold."),
  threshold: z.number().finite().describe("The line the value is compared to."),
  minResults: z
    .number()
    .int()
    .min(0)
    .default(VALUE_ALERT_DEFAULT_MIN_RESULTS)
    .describe(
      "When the statement selects a count AS n, a value made of fewer results never fires and " +
        "leaves an open incident as it is. Not used with batch.",
    ),
  cooldownMinutes: z
    .number()
    .int()
    .min(0)
    .max(VALUE_ALERT_MAX_WINDOW_MINUTES)
    .default(VALUE_ALERT_DEFAULT_COOLDOWN_MINUTES)
    .describe(
      "Minutes after an incident resolves before the same group can fire again. Not used with " +
        "batch: a batch alert fires at most once per settled window.",
    ),
};

const batchField = z
  .object({ metric: batchAlertMetricSchema })
  .describe(
    "Set on an alert that follows a batch-level online evaluation: it fires once per settled " +
      "window, on the window's pass rate, average score or judged count, or when the window " +
      "stopped early (capped, limited or failed). Send it instead of timePeriod, with " +
      "monitorId naming the online evaluation. For pass_rate the threshold is a fraction from " +
      "0 to 1 (0.9 is 90%).",
  );

const timePeriodField = z
  .number()
  .int()
  .min(1)
  .max(VALUE_ALERT_MAX_WINDOW_MINUTES)
  .describe(
    "The window in minutes, bound to the statement's dashboard period parameters. It is " +
      "checked every twelfth of the window, and at most once a minute. Not sent with batch.",
  );

/** A batch alert holds no `timePeriod`, so a release before batch alerts never sweeps it. */
const batchAlertRuleSchemaDefinition = z.object({ ...ruleFields, batch: batchField });
export interface BatchAlertRuleSchema extends Named<typeof batchAlertRuleSchemaDefinition> {}
export const batchAlertRuleSchema: BatchAlertRuleSchema = batchAlertRuleSchemaDefinition;
export type BatchAlertRule = z.output<typeof batchAlertRuleSchema>;

const windowedValueAlertRuleSchema = z.object({ ...ruleFields, timePeriod: timePeriodField });
export type WindowedValueAlertRule = z.output<typeof windowedValueAlertRuleSchema>;

const valueAlertRuleSchemaDefinition = z.union([
  batchAlertRuleSchema,
  windowedValueAlertRuleSchema,
]);
export interface ValueAlertRuleSchema extends Named<typeof valueAlertRuleSchemaDefinition> {}
export const valueAlertRuleSchema: ValueAlertRuleSchema = valueAlertRuleSchemaDefinition;
export type ValueAlertRule = z.output<typeof valueAlertRuleSchema>;
export type ValueAlertRuleInput = z.input<typeof valueAlertRuleSchema>;

/**
 * The rule as the API states it: one object holding either `timePeriod` or `batch`. It stays one
 * object on the wire, so the generated clients keep their classes; it is read as the union.
 */
const valueAlertRuleWireSchemaDefinition = z
  .object({
    ...ruleFields,
    timePeriod: timePeriodField.optional(),
    batch: batchField.optional(),
  })
  .superRefine((rule, context) => {
    if ((rule.timePeriod === undefined) === (rule.batch === undefined)) {
      context.addIssue({
        code: "custom",
        path: ["timePeriod"],
        message: "A value alert states either timePeriod or batch, and not both.",
      });
    }
  })
  .meta({
    not: {
      anyOf: [
        { required: ["timePeriod", "batch"] },
        { not: { anyOf: [{ required: ["timePeriod"] }, { required: ["batch"] }] } },
      ],
    },
  });
export interface ValueAlertRuleWireSchema extends Named<
  typeof valueAlertRuleWireSchemaDefinition
> {}
export const valueAlertRuleWireSchema: ValueAlertRuleWireSchema =
  valueAlertRuleWireSchemaDefinition;
export type ValueAlertRuleWire = z.output<typeof valueAlertRuleWireSchema>;

/** The stored rule of a trigger's actionParams, defaults filled; undefined when it holds none. */
export function parseValueAlertRule(actionParams: unknown): ValueAlertRule | undefined {
  const parsed = valueAlertRuleSchema.safeParse(actionParams);
  return parsed.success ? parsed.data : undefined;
}

export function isBatchAlertRule(rule: ValueAlertRule): rule is BatchAlertRule {
  return "batch" in rule;
}

/** The keys a value alert's rule stores in actionParams, dropped before a new rule is written. */
export const VALUE_ALERT_RULE_KEYS = [
  "operator",
  "threshold",
  "timePeriod",
  "minResults",
  "cooldownMinutes",
  "batch",
] as const;

const METRIC_LABELS: Record<BatchAlertMetric, string> = {
  pass_rate: "batch pass rate (%)",
  average_score: "batch average score",
  judged: "judged in the batch",
  stopped: "batch stopped early (1 is yes)",
};

export function batchAlertMetricLabel({ metric }: { metric: BatchAlertMetric }): string {
  return METRIC_LABELS[metric];
}

/** A batch alert's value and line as its message shows them: a pass rate in percent. */
export function batchAlertShownValues({
  metric,
  value,
  threshold,
}: {
  metric: BatchAlertMetric;
  value: number;
  threshold: number;
}): { value: number; threshold: number } {
  if (metric !== "pass_rate") return { value, threshold };
  const percent = (fraction: number) => Math.round(fraction * 1000) / 10;
  return { value: percent(value), threshold: percent(threshold) };
}

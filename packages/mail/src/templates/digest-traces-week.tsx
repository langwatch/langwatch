import { z } from "zod";

import {
  DigestFrame,
  digestCommonFields,
  formatCompact,
  formatCount,
  formatLatency,
  formatPercent,
  formatUsd,
  percentOf,
} from "./digest-parts.tsx";
import { digestWeekReason } from "./digest-week-rows.ts";
import { type DigestWeekEvaluator, digestEvaluatorSchema } from "./digest-week.tsx";
import { ActionRow, CountTiles, DataTable, DetailTable, Muted } from "./email-layout.tsx";
import { defineTemplate, renderMailTemplate } from "./registry.ts";

const count = z.number().int().nonnegative();

/** Version A of the weekly digest's A/B test (ADR-004): the busiest project's week in numbers. */
export const digestTracesWeekProps = z.object({
  ...digestCommonFields,
  organizationName: z.string().min(1).nullable(),
  projectName: z.string().min(1),
  traces: z.number().int().positive().describe("The busiest visible project's traces this week"),
  previousTraces: count.optional().describe("Absent when last week could not be read"),
  errors: count,
  costUsd: z.number().nonnegative(),
  tokens: count,
  p50Milliseconds: z.number().nonnegative(),
  p95Milliseconds: z.number().nonnegative(),
  topModels: z
    .array(z.object({ name: z.string().min(1), traces: count }))
    .max(3)
    .describe("The models the most traces used, the most used first"),
  evaluations: z
    .array(
      z.object({
        evaluator: digestEvaluatorSchema,
        passRatePercent: z.number().min(0).max(100),
      }),
    )
    .max(3)
    .describe("Each evaluator's share of passed checks; empty when none checked anything"),
  tracesUrl: z.url().describe("A direct link into LangWatch"),
});

export type DigestTracesWeekProps = z.infer<typeof digestTracesWeekProps>;

/** No colon of its own: the send prefixes the organization's name with one. */
export const digestTracesWeekSubject = ({
  projectName,
  traces,
}: Pick<DigestTracesWeekProps, "projectName" | "traces">): string =>
  `${projectName} sent ${formatCount(traces)} traces this week`;

/** The words under the week's trace count: how it compares with last week, when that was read. */
export const tracesCaption = ({
  traces,
  previousTraces,
}: Pick<DigestTracesWeekProps, "traces" | "previousTraces">): string => {
  if (previousTraces === undefined) return "traces this week";
  if (previousTraces === traces) return "traces, the same as last week";
  if (previousTraces === 0) return "traces, up from none last week";
  const change = percentOf({ part: traces - previousTraces, whole: previousTraces });
  const direction = change < 0 ? "down" : "up";
  return `traces, ${direction} ${formatPercent(Math.abs(change))} on last week`;
};

const evaluatorName = (evaluator: DigestWeekEvaluator): string =>
  evaluator.kind === "custom"
    ? "Custom evaluations"
    : evaluator.name.charAt(0).toUpperCase() + evaluator.name.slice(1);

export const DigestTracesWeek = (props: DigestTracesWeekProps) => {
  const { traces, errors, costUsd, topModels, evaluations } = props;
  const errorRate = percentOf({ part: errors, whole: traces });
  const preview = [
    `${formatCount(traces)} traces`,
    `${formatCount(errors)} errors and ${formatUsd(costUsd)} in model costs`,
  ].join(", ");

  return (
    <DigestFrame
      preview={preview}
      heading={`${props.projectName} this week, ${props.weekLabel}`}
      reason={digestWeekReason(props)}
      preferencesUrl={props.preferencesUrl}
    >
      <CountTiles
        tiles={[
          { value: formatCount(traces), label: tracesCaption(props) },
          { value: formatCount(errors), label: `errors, ${errorRate.toFixed(1)}% of traces` },
          { value: formatUsd(costUsd), label: "in model costs" },
        ]}
      />
      <DetailTable
        rows={[
          { label: "Tokens", value: formatCompact(props.tokens) },
          { label: "Latency p50", value: formatLatency(props.p50Milliseconds) },
          { label: "Latency p95", value: formatLatency(props.p95Milliseconds) },
        ]}
      />
      <DataTable
        columns={[
          { key: "model", label: "Top models", width: "70%" },
          { key: "traces", label: "Traces", align: "right", width: "30%" },
        ]}
        rows={topModels.map((model) => ({
          key: model.name,
          cells: { model: model.name, traces: formatCount(model.traces) },
        }))}
      />
      {evaluations.length === 0 ? (
        <Muted>No evaluator recorded a pass or fail this week.</Muted>
      ) : (
        <DataTable
          columns={[
            { key: "evaluator", label: "Evaluations", width: "70%" },
            { key: "rate", label: "Pass rate", align: "right", width: "30%" },
          ]}
          rows={evaluations.map((evaluation) => {
            const name = evaluatorName(evaluation.evaluator);
            return {
              key: name,
              cells: { evaluator: name, rate: formatPercent(evaluation.passRatePercent) },
            };
          })}
        />
      )}
      <ActionRow primary={{ href: props.tracesUrl, label: "Open the traces" }} />
    </DigestFrame>
  );
};

const BASE = "https://app.langwatch.ai";
/** The tags the digest's rules add to every link into the app (ADR-004). */
const TAGS =
  "utm_source=langwatch&utm_medium=email&utm_campaign=weekly-digest" +
  "&utm_content=digest-traces-week&utm_term=simple-stats";
const common = {
  weekLabel: "Nov 16 to 22",
  preferencesUrl: `${BASE}/settings/profile#email-preferences`,
} as const;

export const digestTracesWeekTemplate = defineTemplate({
  id: "digest-traces-week",
  title: "Weekly digest: simple stats",
  sentWhen:
    "Half the digest's readers (ADR-004), when the feed would send and a project had traces.",
  schema: digestTracesWeekProps,
  subject: digestTracesWeekSubject,
  Component: DigestTracesWeek,
  fixtures: {
    "busy project": {
      ...common,
      organizationName: "Harbourline",
      projectName: "Support agent",
      traces: 128_430,
      previousTraces: 108_840,
      errors: 1_284,
      costUsd: 642.18,
      tokens: 96_500_000,
      p50Milliseconds: 820,
      p95Milliseconds: 4_350,
      topModels: [
        { name: "gpt-5", traces: 71_200 },
        { name: "claude-sonnet-4", traces: 42_900 },
        { name: "gpt-5-mini", traces: 14_330 },
      ],
      evaluations: [
        { evaluator: { kind: "catalogue", name: "faithfulness" }, passRatePercent: 94 },
        { evaluator: { kind: "catalogue", name: "pii detection" }, passRatePercent: 99 },
        { evaluator: { kind: "custom" }, passRatePercent: 87 },
      ],
      tracesUrl: `${BASE}/support-agent/traces?${TAGS}`,
    },
    "small project, no evaluations": {
      ...common,
      organizationName: "Oakridge Studio",
      projectName: "Docs helper",
      traces: 37,
      errors: 0,
      costUsd: 0.41,
      tokens: 88_000,
      p50Milliseconds: 310,
      p95Milliseconds: 900,
      topModels: [{ name: "gpt-5-mini", traces: 37 }],
      evaluations: [],
      tracesUrl: `${BASE}/docs-helper/traces?${TAGS}`,
    },
    "quiet week after a spike": {
      ...common,
      organizationName: null,
      projectName: "Sales copilot",
      traces: 9_860,
      previousTraces: 17_000,
      errors: 310,
      costUsd: 58.9,
      tokens: 7_100_000,
      p50Milliseconds: 1_450,
      p95Milliseconds: 12_800,
      topModels: [
        { name: "claude-sonnet-4", traces: 6_100 },
        { name: "gpt-5", traces: 3_760 },
      ],
      evaluations: [
        { evaluator: { kind: "catalogue", name: "faithfulness" }, passRatePercent: 71 },
      ],
      tracesUrl: `${BASE}/sales-copilot/traces?${TAGS}`,
    },
  },
});

/** Rendered by the digest module, which owns the envelope and its one-click unsubscribe. */
export const renderDigestTracesWeekEmail = async (
  props: DigestTracesWeekProps,
): Promise<{ subject: string; html: string }> => {
  const { subject, html } = await renderMailTemplate(digestTracesWeekTemplate, props);
  return { subject, html };
};

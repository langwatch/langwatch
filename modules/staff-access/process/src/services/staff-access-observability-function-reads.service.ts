import {
  STAFF_ACCESS_METRIC_LABELS,
  STAFF_ACCESS_OBSERVABILITY_LIMITS,
  StaffObservabilityNotConfiguredError,
  type STAFF_ACCESS_OBSERVABILITY_FUNCTIONS,
  type StaffAccessFunctionInput,
  type StaffAccessFunctionOutput,
} from "@langwatch/staff-access-contract";
import { type Instant, Temporal } from "@langwatch/time";

import type { StaffAccessChannels } from "../channels/staff-access.channels.ts";
import {
  isoOfMs,
  pageInputOf,
  pageOf,
  type StaffAccessFunctionRuns,
} from "../rules/staff-access-function.rules.ts";
import {
  foldSeries,
  metricRateQuery,
  rateSecondsOf,
} from "../rules/staff-access-observability.rules.ts";

type ObservabilityReadsDeps = Readonly<{
  channels: Pick<StaffAccessChannels, "grafana" | "prometheus">;
}>;

const limits = STAFF_ACCESS_OBSERVABILITY_LIMITS;

/** The observability functions' reads: Grafana's alert rules and allowlisted counter rates. */
export class StaffAccessObservabilityFunctionReadsService {
  readonly reads: StaffAccessFunctionRuns<keyof typeof STAFF_ACCESS_OBSERVABILITY_FUNCTIONS>;

  private constructor(private readonly deps: ObservabilityReadsDeps) {
    this.reads = {
      "platform.alert_rules": (call) => this.alertRules(call),
      "platform.metric_rate": (call) => this.metricRate(call),
    };
  }

  static create(deps: ObservabilityReadsDeps): StaffAccessObservabilityFunctionReadsService {
    return new StaffAccessObservabilityFunctionReadsService(deps);
  }

  /** @throws {StaffObservabilityNotConfiguredError} when Grafana's address or token is unset */
  private async alertRules({
    input,
  }: {
    input: StaffAccessFunctionInput<"platform.alert_rules">;
  }): Promise<StaffAccessFunctionOutput<"platform.alert_rules">> {
    const grafana = this.deps.channels.grafana;
    if (!grafana.configured) throw new StaffObservabilityNotConfiguredError({ store: "grafana" });
    const rules = await grafana.channel.findAlertRules();
    return pageOf({
      rows: [...rules],
      keyOf: (rule) => `${rule.folder}\u0000${rule.ruleGroup}\u0000${rule.uid}`,
      name: "platform.alert_rules",
      ...pageInputOf(input),
    });
  }

  /** @throws {StaffObservabilityNotConfiguredError} when Prometheus's address is unset */
  private async metricRate({
    input,
    at,
  }: {
    input: StaffAccessFunctionInput<"platform.metric_rate">;
    at: Instant;
  }): Promise<StaffAccessFunctionOutput<"platform.metric_rate">> {
    const prometheus = this.deps.channels.prometheus;
    if (!prometheus.configured) {
      throw new StaffObservabilityNotConfiguredError({ store: "prometheus" });
    }
    const windowSeconds = input.windowSeconds ?? limits.defaultWindowSeconds;
    const stepSeconds = input.stepSeconds ?? limits.defaultStepSeconds;
    const until = input.until ? Temporal.Instant.from(input.until) : at;
    const endSeconds = Math.floor(until.epochMilliseconds / 1000);
    const startSeconds = endSeconds - windowSeconds;
    const rateSeconds = rateSecondsOf(stepSeconds);
    const label = STAFF_ACCESS_METRIC_LABELS[input.metric];
    const series = await prometheus.channel.queryRange({
      query: metricRateQuery({ metric: input.metric, rateSeconds }),
      startSeconds,
      endSeconds,
      stepSeconds,
    });
    const folded = foldSeries({ series, label });
    const rows = folded.rows.map((row) => {
      const points = [...row.points.entries()].toSorted(([a], [b]) => a - b);
      return {
        labelValue: row.labelValue,
        times: points.map(([atSeconds]) => isoOfMs(atSeconds * 1000)),
        perSecond: points.map(([, value]) => value),
      };
    });
    return {
      metric: input.metric,
      label,
      from: isoOfMs(startSeconds * 1000),
      until: isoOfMs(endSeconds * 1000),
      stepSeconds,
      rateSeconds,
      withheldSeries: folded.withheld,
      series: pageOf({
        rows,
        keyOf: (row) => row.labelValue,
        name: "platform.metric_rate",
        limit: input.limit ?? limits.maxSeries,
        ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
      }),
    };
  }
}

import { seriesOfMatrix } from "../../rules/staff-access-observability.rules.ts";
import type { PrometheusChannel, PrometheusSeries } from "../prometheus.channel.ts";
import { HttpObservabilityStoreChannel } from "./http.observability-store.channel.ts";

/** Prometheus's HTTP range query; the query is the one staff access wrote. */
export class HttpPrometheusChannel implements PrometheusChannel {
  private constructor(private readonly store: HttpObservabilityStoreChannel) {}

  static create({
    origin,
    timeoutMs,
    maxBytes,
  }: {
    origin: string;
    timeoutMs?: number;
    maxBytes?: number;
  }): HttpPrometheusChannel {
    return new HttpPrometheusChannel(
      HttpObservabilityStoreChannel.create({
        store: "prometheus",
        origin,
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
        ...(maxBytes === undefined ? {} : { maxBytes }),
      }),
    );
  }

  queryRange(
    input: Parameters<PrometheusChannel["queryRange"]>[0],
  ): Promise<readonly PrometheusSeries[]> {
    return this.store.readJson({
      path: "/api/v1/query_range",
      parameters: {
        query: input.query,
        start: input.startSeconds,
        end: input.endSeconds,
        step: input.stepSeconds,
      },
      understand: seriesOfMatrix,
    });
  }
}

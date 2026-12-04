import { alertRulesOfRuler } from "../../rules/staff-access-observability.rules.ts";
import type { GrafanaAlertRule, GrafanaChannel } from "../grafana.channel.ts";
import { HttpObservabilityStoreChannel } from "./http.observability-store.channel.ts";

/** Grafana's ruler API with a Viewer token; only the rule fields the function answers are read. */
export class HttpGrafanaChannel implements GrafanaChannel {
  private constructor(private readonly store: HttpObservabilityStoreChannel) {}

  static create({
    origin,
    readToken,
    timeoutMs,
    maxBytes,
  }: {
    origin: string;
    readToken: string;
    timeoutMs?: number;
    maxBytes?: number;
  }): HttpGrafanaChannel {
    return new HttpGrafanaChannel(
      HttpObservabilityStoreChannel.create({
        store: "grafana",
        origin,
        headers: { authorization: `Bearer ${readToken}` },
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
        ...(maxBytes === undefined ? {} : { maxBytes }),
      }),
    );
  }

  findAlertRules(): Promise<readonly GrafanaAlertRule[]> {
    return this.store.readJson({
      path: "/api/ruler/grafana/api/v1/rules",
      understand: alertRulesOfRuler,
    });
  }
}

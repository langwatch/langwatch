// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import { counter, type CounterHandle } from "@langwatch/observability/metrics";

import type { CustomerIoChannelOptions } from "../customer-io.channel.ts";
import { CUSTOMER_IO_PATHS } from "./http.customer-io.channel.ts";
import { POSTHOG_BATCH_PATH } from "./http.posthog.channel.ts";

export const NURTURING_SINK_FAILURES_METRIC_NAME = "nurturing_sink_failures_total";

export type NurturingSink = "customer_io" | "posthog";

/** What a sink's channel tells of a call its vendor did not take; one shape for both sinks. */
export type SinkErrorReporter = NonNullable<CustomerIoChannelOptions["errorReporter"]>;

/** A refused key's statuses, reported at 0 per path so an `increase()` alert sees the first. */
const REFUSED_KEY_STATUSES = ["401", "403"] as const;

/**
 * Tells our own alerts that Customer.io or PostHog refused a call: one count per failed Customer.io
 * call or given-up PostHog flush, one series per sink, path and status, so a refused key raises
 * one alert however many fail. Reads only path and status, never error text, key or person.
 */
export class HttpSinkFailureAlertsChannel {
  static create(): HttpSinkFailureAlertsChannel {
    return new HttpSinkFailureAlertsChannel(
      counter({
        name: NURTURING_SINK_FAILURES_METRIC_NAME,
        description:
          "Calls Customer.io or PostHog did not take, by sink, path and status; " +
          "status is `no_answer` when none came. A run of 401 or 403 is a refused key.",
        zeroSeries: [
          ...CUSTOMER_IO_PATHS.map((path) => ({ sink: "customer_io", path })),
          { sink: "posthog", path: POSTHOG_BATCH_PATH },
        ].flatMap((series) => REFUSED_KEY_STATUSES.map((status) => ({ ...series, status }))),
      }),
    );
  }

  private constructor(private readonly failures: CounterHandle) {}

  /** A channel's error reporter for one sink; the channel's own log line stays as it was. */
  reporterFor(sink: NurturingSink): SinkErrorReporter {
    return {
      capture: (_error, context) => {
        const { path, status } = context ?? {};
        this.failures.inc({
          sink,
          path: typeof path === "string" ? path : "unknown",
          status: typeof status === "number" ? String(status) : "no_answer",
        });
      },
    };
  }
}

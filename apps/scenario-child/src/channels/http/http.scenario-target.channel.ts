import { fetchValidatedDestination } from "@langwatch/egress/ssrf/fenced-fetch";
import { createSsrfUrlValidator } from "@langwatch/egress/ssrf/url-validator";
import { decodeScenarioEgressPolicy } from "@langwatch/scenario-contract";

import type { ScenarioChildEnvironment } from "../../config.ts";
import type { ScenarioHttp, ScenarioHttpResponse } from "./http.serialized-http-agent.channel.ts";

/**
 * The one egress the run makes on its own account. An HTTP target is a URL the customer typed, so
 * it goes through the same metadata-and-redirect fence as every other outbound request.
 */
export class HttpScenarioTargetChannel implements ScenarioHttp {
  static create(
    environment: Pick<ScenarioChildEnvironment, "egressPolicy" | "rejectUnauthorized">,
  ): HttpScenarioTargetChannel {
    return new HttpScenarioTargetChannel(environment);
  }

  private readonly validate: ReturnType<typeof createSsrfUrlValidator>;
  private readonly rejectUnauthorized: boolean;

  private constructor(
    environment: Pick<ScenarioChildEnvironment, "egressPolicy" | "rejectUnauthorized">,
  ) {
    this.validate = createSsrfUrlValidator(decodeScenarioEgressPolicy(environment.egressPolicy));
    this.rejectUnauthorized = environment.rejectUnauthorized;
  }

  async fetch({
    url,
    logName,
    init,
  }: Parameters<ScenarioHttp["fetch"]>[0]): Promise<ScenarioHttpResponse> {
    const validated = await this.validate(url, { logName });
    return fetchValidatedDestination(validated, init, {
      rejectUnauthorized: this.rejectUnauthorized,
    });
  }
}

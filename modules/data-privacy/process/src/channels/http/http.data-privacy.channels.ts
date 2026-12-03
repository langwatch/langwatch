import { LambdaClient } from "@aws-sdk/client-lambda";
import { ApiKeyApi } from "@langwatch/api-key-contract";
import type { DataPrivacyServerConfig } from "@langwatch/data-privacy-contract";
import { createLogger } from "@langwatch/observability";
import type { BoundApis } from "@langwatch/process";

import { piiRedactionModelTargetOf } from "../../rules/pii-redaction-model.rules.ts";
import { AwsPiiRedactionModelChannel } from "../aws.pii-redaction-model.channel.ts";
import type { DataPrivacyChannels } from "../data-privacy.channels.ts";
import type { PiiModelChannel } from "../pii-model.channel.ts";
import { HttpPiiModelChannel } from "./http.pii-model.channel.ts";

const logger = createLogger("langwatch:data-privacy:pii-redaction-model");

/** PII detection goes to the PII model, by Lambda ARN or HTTP address. */
export class HttpDataPrivacyChannels {
  static readonly requires = [] as const;
  static readonly binds = { apiKeys: ApiKeyApi } as const;

  static create({
    config,
    bound,
  }: {
    config: DataPrivacyServerConfig;
    bound: BoundApis<typeof HttpDataPrivacyChannels.binds>;
  }): DataPrivacyChannels {
    return {
      piiRedactionModel: piiRedactionModelChannel({ config }),
      apiKeys: bound.apiKeys,
    };
  }
}

/** An unusable setting is logged and leaves the model unconfigured: Strict redaction then fails. */
function piiRedactionModelChannel({
  config,
}: {
  config: DataPrivacyServerConfig;
}): PiiModelChannel {
  const target = piiRedactionModelTargetOf(config.piiRedactionModelEndpoint);

  if (target.kind === "lambda") {
    // The pod's own role (IRSA) signs the invoke, through the SDK's default credential chain.
    const lambda = new LambdaClient({ region: target.region, maxAttempts: 1 });
    return AwsPiiRedactionModelChannel.create({ lambda, functionArn: target.functionArn });
  }

  if (target.kind === "invalid") {
    logger.error(
      { reason: target.reason },
      "PII redaction model setting is unusable; no PII model is configured",
    );
  }

  return HttpPiiModelChannel.create({
    endpoint: target.kind === "http" ? target.endpoint : void 0,
  });
}

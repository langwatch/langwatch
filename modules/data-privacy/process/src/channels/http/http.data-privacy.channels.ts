import { LambdaClient } from "@aws-sdk/client-lambda";
import { ApiKeyApi } from "@langwatch/api-key-contract";
import type { DataPrivacyServerConfig } from "@langwatch/data-privacy-contract";
import { createLogger } from "@langwatch/observability";
import type { BoundApis } from "@langwatch/process";

import { piiRedactionModelTargetOf } from "../../rules/pii-redaction-model.rules.ts";
import { AwsPiiRedactionModelChannel } from "../aws.pii-redaction-model.channel.ts";
import type { DataPrivacyChannels } from "../data-privacy.channels.ts";
import type { PiiRedactionModelChannel } from "../pii-redaction-model.channel.ts";
import { HttpPiiRedactionModelChannel } from "./http.pii-redaction-model.channel.ts";

const logger = createLogger("langwatch:data-privacy:pii-redaction-model");

/** PII detection goes to the PII redaction model, over HTTP or as a Lambda invoke. */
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
    return { piiRedactionModel: piiRedactionModelChannel({ config }), apiKeys: bound.apiKeys };
  }
}

/** An unusable setting is logged and leaves the model unconfigured: this process checks the texts. */
function piiRedactionModelChannel({
  config,
}: {
  config: DataPrivacyServerConfig;
}): PiiRedactionModelChannel {
  const target = piiRedactionModelTargetOf(config.piiRedactionModelEndpoint);

  if (target.kind === "lambda") {
    // The pod's own role (IRSA) signs the invoke, through the SDK's default credential chain.
    const lambda = new LambdaClient({ region: target.region, maxAttempts: 1 });
    return AwsPiiRedactionModelChannel.create({ lambda, functionArn: target.functionArn });
  }

  if (target.kind === "invalid") {
    logger.error(
      { reason: target.reason },
      "PII redaction model setting is unusable; checking texts in this process",
    );
  }

  return HttpPiiRedactionModelChannel.create({
    endpoint: target.kind === "http" ? target.endpoint : void 0,
  });
}

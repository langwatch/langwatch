import { ApiKeyApi } from "@langwatch/api-key-contract";
import type { DataPrivacyServerConfig } from "@langwatch/data-privacy-contract";
import type { BoundApis } from "@langwatch/process";

import type { DataPrivacyChannels } from "../data-privacy.channels.ts";
import { MemoryPiiModelChannel } from "./memory.pii-model.channel.ts";

/** Detections are recorded and answered from a scripted queue; nothing leaves the process. */
export class MemoryDataPrivacyChannels {
  static readonly requires = [] as const;
  static readonly binds = { apiKeys: ApiKeyApi } as const;

  static create({
    config,
    bound,
  }: {
    config: DataPrivacyServerConfig;
    bound: BoundApis<typeof MemoryDataPrivacyChannels.binds>;
  }): DataPrivacyChannels {
    return {
      piiRedactionModel: MemoryPiiModelChannel.create({
        endpoint: config.piiRedactionModelEndpoint,
      }),
      apiKeys: bound.apiKeys,
    };
  }
}

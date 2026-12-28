// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import { Config, type ConfigOf, publicBaseUrl } from "@langwatch/config";
import { opsConfig } from "@langwatch/ops-contract";
import { z } from "zod";

/**
 * Digest's settings: the deployment origin its email links and unsubscribe address use, and the
 * owner-tests endpoint's two (ADR-005): ops's own operator key, picked as the same leaf so it keeps
 * one owner, and the one account the tests go to. Either unset, that endpoint refuses.
 */
export const digestConfig = Config.define((c) => ({
  publicBaseUrl,
  opsApiKey: opsConfig.apiKey,
  ownerEmail: c.env("DIGEST_OWNER_EMAIL", z.string().trim().pipe(z.email()).optional()),
}));

export type DigestServerConfig = ConfigOf<typeof digestConfig>;

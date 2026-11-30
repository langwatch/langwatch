// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import { Config, type ConfigOf, publicBaseUrl } from "@langwatch/config";
import { z } from "zod";

/**
 * Digest's settings: the deployment origin its email links and unsubscribe address use, and the
 * one account the agent endpoint may send test digests to (ADR-005); unset, that endpoint refuses.
 */
export const digestConfig = Config.define((c) => ({
  publicBaseUrl,
  ownerEmail: c.env("DIGEST_OWNER_EMAIL", z.string().optional()),
}));

export type DigestServerConfig = ConfigOf<typeof digestConfig>;

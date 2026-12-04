import { fileURLToPath } from "node:url";

import { OriginCheck, trustedHopRange } from "@langwatch/api/policy";
import {
  Config,
  ConfigParseError,
  docsOrigins,
  environmentBooleanSchema,
  type ProcessConfigOf,
} from "@langwatch/config";
import { Secret } from "@langwatch/secrets";
import { z } from "zod";

/** The previous release refused an instance admin key under 32 characters; blank is absent. */
const instanceAdminKey = {
  parse(value: string): string {
    if (value.length >= 32) return value;
    throw new ConfigParseError([
      "http.instanceAdmin ← LANGWATCH_INSTANCE_ADMIN_API_KEY: must be at least 32 characters",
    ]);
  },
};

/**
 * A guessable origin secret is no check at all: 32 characters or more. Surrounding whitespace (a
 * trailing newline from a mounted file) is refused, since a header value never carries it.
 */
const originSecret = {
  parse(value: string): string {
    if (value !== value.trim()) {
      throw new ConfigParseError([
        "http.originSecret ← ORIGIN_AUTH_SECRET: must not start or end with whitespace or a newline",
      ]);
    }
    if (value.length >= 32) return value;
    throw new ConfigParseError([
      "http.originSecret ← ORIGIN_AUTH_SECRET: must be at least 32 characters",
    ]);
  },
};

const ORIGIN_HEADER = "x-langwatch-origin-auth";
/** An HTTP field name: one or more token characters (RFC 9110 section 5.1). */
const HTTP_FIELD_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

export const apiOwner = {
  name: "http",
  config: Config.define((c) => ({
    trustedProxies: c.env(
      "TRUSTED_PROXY_ADDRESSES",
      z
        .string()
        .optional()
        .transform((value) => {
          if (value === undefined) return void 0;
          return value
            .split(",")
            .map((address) => address.trim())
            .filter(Boolean);
        })
        .superRefine((entries, context) => {
          const unreadable = (entries ?? []).filter((entry) => trustedHopRange(entry) === void 0);
          if (unreadable.length === 0) return;
          context.addIssue({
            code: "custom",
            message: `not an IPv4/IPv6 address or CIDR range: ${unreadable.join(", ")}`,
          });
        }),
    ),
    // CF-Connecting-IP is forgeable by anyone reaching the origin directly: read only from a
    // trusted peer.
    trustCloudflare: c.env("TRUST_CLOUDFLARE_CLIENT_IP", environmentBooleanSchema.default(false)),
    /** Optional origin check (specs/security/origin-check-header.feature); off unless set. */
    originMode: c.env("ORIGIN_AUTH_MODE", z.enum(["off", "log", "enforce"]).default("off")),
    originHeader: c.env(
      "ORIGIN_AUTH_HEADER",
      z
        .string()
        .trim()
        .regex(HTTP_FIELD_NAME, "not an HTTP header name (letters, digits and !#$%&'*+-.^_`|~)")
        .default(ORIGIN_HEADER),
    ),
    originExempt: c.env(
      "ORIGIN_AUTH_EXEMPT_ADDRESSES",
      z
        .string()
        .default("")
        .transform((value) =>
          value
            .split(",")
            .map((address) => address.trim())
            .filter(Boolean),
        )
        .superRefine((entries, context) => {
          const unreadable = entries.filter((entry) => trustedHopRange(entry) === void 0);
          if (unreadable.length === 0) return;
          context.addIssue({
            code: "custom",
            message: `not an IPv4/IPv6 address or CIDR range: ${unreadable.join(", ")}`,
          });
        }),
    ),
    bundleDirectory: c.env(
      "LANGWATCH_UI_DIST_DIR",
      z
        .string()
        .default(fileURLToPath(new URL("../../../../apps/ui/dist/client", import.meta.url))),
    ),
    assetBase: c.env("LANGWATCH_ASSET_BASE", z.string().optional()),
    /** `LANGWATCH_DOCS_ORIGINS`, shared with api-key so the mint and CORS agree (ADR-185). */
    docsOrigins,
  })),
  secrets: {
    originSecret: Secret.load("ORIGIN_AUTH_SECRET", { optional: true, schema: originSecret }),
    instanceAdmin: Secret.load("LANGWATCH_INSTANCE_ADMIN_API_KEY", {
      optional: true,
      schema: instanceAdminKey,
    }),
  },
} as const;
export type ApiHostConfig = ProcessConfigOf<readonly [typeof apiOwner]>["http"];

/** CF-Connecting-IP is honoured only from a declared peer, so the flag alone would do nothing. */
export function cloudflareTrustOf(
  config: Pick<ApiHostConfig, "trustedProxies" | "trustCloudflare">,
): boolean {
  if (!config.trustCloudflare) return false;
  if ((config.trustedProxies ?? []).length > 0) return true;
  throw new ConfigParseError([
    "http.trustCloudflare ← TRUST_CLOUDFLARE_CLIENT_IP: set TRUSTED_PROXY_ADDRESSES to the Cloudflare ranges it is read from",
  ]);
}

/**
 * The origin check, built where the secret is in hand. A mode other than off with no secret
 * refuses to boot.
 */
export function originCheckOf(
  config: Pick<ApiHostConfig, "originMode" | "originHeader" | "originExempt">,
  secret: string | undefined,
): OriginCheck | undefined {
  if (config.originMode === "off") return void 0;
  if (secret === undefined || secret === "") {
    throw new ConfigParseError([
      `http.originMode ← ORIGIN_AUTH_MODE=${config.originMode}: set ORIGIN_AUTH_SECRET to the value the header carries`,
    ]);
  }

  return OriginCheck.create({
    mode: config.originMode,
    header: config.originHeader,
    secret,
    exemptAddresses: config.originExempt,
  });
}

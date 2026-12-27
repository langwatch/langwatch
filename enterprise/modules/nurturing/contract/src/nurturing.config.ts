import { Config, posthogHost, posthogKey, type ConfigOf } from "@langwatch/config";
import { Secret } from "@langwatch/secrets/secret";
import { z } from "zod";

/** "on" switches the sync on; unset or "off" keeps it off; anything else refuses the boot. */
const onOrOff = z
  .enum(["on", "off"])
  .default("off")
  .transform((value) => value === "on");
/** An http(s) URL without credentials: errors and logs name the URL. */
const baseUrl = z
  .url({ protocol: /^https?$/ })
  .refine((value) => !hasCredentials(value), "must not carry a user name or password");
// A regex, as a contract has no `URL` type; like the parser, it lets slashes be missing or "\".
function hasCredentials(value: string): boolean {
  return /^[a-z]+:[/\\]*[^/\\?#]*@/i.test(value.trim());
}
/** A comma list of at most 500 user ids; unset or empty means no list. */
const userIdList = z
  .string()
  .optional()
  .transform((value) =>
    (value ?? "")
      .split(",")
      .map((id) => id.trim())
      .filter(Boolean),
  )
  .pipe(z.array(z.string()).max(500, "at most 500 user ids"));

/** The PostHog target is shared deployment config: the same leaves ops reads. */
export const nurturingConfig = Config.define((c) => ({
  /** Customer.io's data centre; the channel sends to the EU one unless this names "us". */
  customerIoRegion: c.env("CUSTOMER_IO_REGION", z.enum(["us", "eu"]).optional()),
  /** Replaces the regional CDP endpoint, e.g. a local analyticssim; absent, the vendor's. */
  customerIoBaseUrl: c.env("CUSTOMER_IO_BASE_URL", baseUrl.optional()),
  posthogKey,
  posthogHost,
  /** Off at release; switch-on steps: process README, "Switching on the email verified sync". */
  emailVerifiedSync: {
    enabled: c.env("NURTURING_EMAIL_VERIFIED_SYNC", onOrOff),
    /** "everyone" walks every account; the default "list" sends only `userIds`. */
    scope: c.env(
      "NURTURING_EMAIL_VERIFIED_SYNC_SCOPE",
      z.enum(["list", "everyone"]).default("list"),
    ),
    /** The people of the "list" scope (at most 500); none listed, nobody is sent. */
    userIds: c.env("NURTURING_EMAIL_VERIFIED_SYNC_USER_IDS", userIdList),
    /** The most people one run sends; under five, the refusals-in-a-row alarm could not fire. */
    maxPerRun: c.env(
      "NURTURING_EMAIL_VERIFIED_SYNC_MAX_PER_RUN",
      z.coerce.number().int().min(5).max(10_000).default(500),
    ),
    /** Runs in a row stopping for later that raise the alarm; 4 is an hour. */
    laterRunsBeforeAlarm: c.env(
      "NURTURING_EMAIL_VERIFIED_SYNC_LATER_RUNS_BEFORE_ALARM",
      z.coerce.number().int().positive().max(1_000).default(4),
    ),
  },
}));

export type NurturingServerConfig = ConfigOf<typeof nurturingConfig>;

export const nurturingSecrets = {
  /** Customer.io's track API key; absent, no lifecycle signal is sent, as on main. */
  customerIoApiKey: Secret.load("CUSTOMER_IO_API_KEY", { optional: true }),
} as const;

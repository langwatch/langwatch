import { Config, type ConfigOf } from "@langwatch/config";
import { defineBrowserConfig } from "@langwatch/config/public-app-config";
import type { Named } from "@langwatch/module";
import { z } from "zod";

/**
 * Parse at the leaf for one answer across processes; blank widens filter
 * predicates so it resolves to absent.
 */
const blankIsAbsent = z
  .string()
  .optional()
  .transform((value) => value?.trim() || void 0);

const commaSeparatedIds = z
  .string()
  .optional()
  .transform((value): readonly string[] => [
    ...new Set(
      (value ?? "")
        .split(",")
        .map((id) => id.trim())
        .filter((id) => id.length > 0),
    ),
  ]);

const EPOCH_CACHE_OFF = new Set(["0", "false", "off", "no"]);

export const authzServerConfig = Config.define((c) => ({
  /** The L1 grants cache's kill switch: on unless 0/false/off/no, in any casing or padding. */
  epochCacheEnabled: c.env(
    "AUTHZ_EPOCH_CACHE",
    z
      .string()
      .optional()
      .transform((value) => !EPOCH_CACHE_OFF.has((value ?? "").trim().toLowerCase())),
  ),
  demoProjectId: c.env("DEMO_PROJECT_ID", blankIsAbsent),
  /** The account the demo project's work is attributed to; the project is readable by everybody. */
  demoProjectUserId: c.env("DEMO_PROJECT_USER_ID", blankIsAbsent),
  /** The demo project's address-bar slug, which the browser recognises. */
  demoProjectSlug: c.env("DEMO_PROJECT_SLUG", blankIsAbsent),
  /** Organizations whose personal projects only their owners open, whatever the flag says. */
  personalProjectsSealedOrganizationIds: c.env(
    "PERSONAL_PROJECTS_SEALED_ORG_IDS",
    commaSeparatedIds,
  ),
}));

export type AuthzServerConfig = ConfigOf<typeof authzServerConfig>;

const authzWebConfigSchemaDefinition = z.strictObject({
  demoProjectSlug: z.string().min(1).optional(),
});
export interface AuthzWebConfigSchema extends Named<typeof authzWebConfigSchemaDefinition> {}
export const authzWebConfigSchema: AuthzWebConfigSchema = authzWebConfigSchemaDefinition;

export type AuthzWebConfig = z.infer<typeof authzWebConfigSchema>;

export const authzBrowserConfig = defineBrowserConfig({
  schema: authzWebConfigSchema,
  project: (config: AuthzServerConfig) =>
    config.demoProjectSlug ? { demoProjectSlug: config.demoProjectSlug } : {},
});

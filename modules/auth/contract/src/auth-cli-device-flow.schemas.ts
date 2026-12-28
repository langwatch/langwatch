import type { Named } from "@langwatch/module";
import { z } from "zod";

const deviceCodeRequestSchemaDefinition = z.object({
  scopes: z.array(z.string()).optional(),
  credential_type: z.enum(["device_session", "project_api_key"]).default("device_session"),
  /**
   * `langwatch login --management`: the CLI key should also carry the
   * management permissions a CLI login key leaves out by default, limited to
   * the ones the approving person holds.
   */
  management: z.boolean().default(false),
  /**
   * A known app connecting a project, named on the approval page. A fixed list,
   * never free text, so no caller can pose as an app it is not. Project grants only.
   */
  client: z.enum(["laze"]).optional(),
  /** The CLI keeps one key per organization, so the approval may reach all of them (ADR-212). */
  multi_organization: z.boolean().default(false),
});
export interface DeviceCodeRequestSchema extends Named<typeof deviceCodeRequestSchemaDefinition> {}
export const deviceCodeRequestSchema: DeviceCodeRequestSchema = deviceCodeRequestSchemaDefinition;

const clientInfoSchemaDefinition = z
  .object({
    device_label: z.string().max(128).optional(),
    hostname: z.string().max(255).optional(),
    uname: z.string().max(64).optional(),
    platform: z.string().max(32).optional(),
  })
  .optional();
export interface ClientInfoSchema extends Named<typeof clientInfoSchemaDefinition> {}
export const clientInfoSchema: ClientInfoSchema = clientInfoSchemaDefinition;

/** A device code as it is minted: random bytes in base64url, so any other character is refused. */
const deviceCodeSchema = z.string().regex(/^[\w-]+$/);

const exchangeRequestSchemaDefinition = z.object({
  device_code: deviceCodeSchema,
  client_info: clientInfoSchema,
});
export interface ExchangeRequestSchema extends Named<typeof exchangeRequestSchemaDefinition> {}
export const exchangeRequestSchema: ExchangeRequestSchema = exchangeRequestSchemaDefinition;

/** A rotation may re-scope the session to another project the person can reach, by id or slug. */
const refreshRequestSchemaDefinition = z.object({
  refresh_token: z.string().min(1),
  project_id: z.string().min(1).optional(),
  project_slug: z.string().min(1).optional(),
});
export interface RefreshRequestSchema extends Named<typeof refreshRequestSchemaDefinition> {}
export const refreshRequestSchema: RefreshRequestSchema = refreshRequestSchemaDefinition;

/**
 * What a multi-organization login reaches: every organization the person belongs to (and any
 * they join later), a list of organizations, or a list of projects in any of them (ADR-212).
 */
const cliLoginReachSchemaDefinition = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("all") }),
  z.object({
    kind: z.literal("organizations"),
    organization_ids: z.array(z.string().min(1).max(64)).min(1).max(100),
  }),
  z.object({
    kind: z.literal("projects"),
    project_ids: z.array(z.string().min(1).max(64)).min(1).max(200),
  }),
]);
export interface CliLoginReachSchema extends Named<typeof cliLoginReachSchemaDefinition> {}
export const cliLoginReachSchema: CliLoginReachSchema = cliLoginReachSchemaDefinition;
export type CliLoginReach = z.infer<typeof cliLoginReachSchema>;

const approveRequestSchemaDefinition = z.object({
  user_code: z.string().min(1),
  /** The organization the session is anchored in; required unless `reach` is sent. */
  organization_id: z.string().min(1).optional(),
  reach: cliLoginReachSchema.optional(),
  project_id: z.string().optional(),
  key_selection: z
    .object({
      bindings: z
        .array(
          z.object({
            scope_type: z.enum(["ORGANIZATION", "TEAM", "PROJECT"]),
            scope_id: z.string().min(1).max(64),
          }),
        )
        .max(200),
      permissions: z.array(z.string().min(1).max(128)).max(500),
    })
    .optional(),
});
export interface ApproveRequestSchema extends Named<typeof approveRequestSchemaDefinition> {}
export const approveRequestSchema: ApproveRequestSchema = approveRequestSchemaDefinition;

const denyRequestSchemaDefinition = z.object({ user_code: z.string().min(1) });
export interface DenyRequestSchema extends Named<typeof denyRequestSchemaDefinition> {}
export const denyRequestSchema: DenyRequestSchema = denyRequestSchemaDefinition;

const logoutRequestSchemaDefinition = z.object({
  refresh_token: z.string().optional(),
  access_token: z.string().optional(),
});
export interface LogoutRequestSchema extends Named<typeof logoutRequestSchemaDefinition> {}
export const logoutRequestSchema: LogoutRequestSchema = logoutRequestSchemaDefinition;

const lookupQuerySchemaDefinition = z.object({ user_code: z.string().optional() });
export interface LookupQuerySchema extends Named<typeof lookupQuerySchemaDefinition> {}
export const lookupQuerySchema: LookupQuerySchema = lookupQuerySchemaDefinition;

/** The approval stream the CLI waits on: its device code is the whole credential. */
const deviceApprovalQuerySchemaDefinition = z.object({ device_code: deviceCodeSchema });
export interface DeviceApprovalQuerySchema extends Named<
  typeof deviceApprovalQuerySchemaDefinition
> {}
export const deviceApprovalQuerySchema: DeviceApprovalQuerySchema =
  deviceApprovalQuerySchemaDefinition;

export function cliUserTokensIndexKey(userId: string): string {
  return `lwcli:user:${userId}:tokens`;
}

export function cliAccessTokenKey(token: string): string {
  return `lwcli:access:${token}`;
}

export function cliRefreshTokenKey(token: string): string {
  return `lwcli:refresh:${token}`;
}

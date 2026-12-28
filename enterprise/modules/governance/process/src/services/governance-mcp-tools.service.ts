// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
// MCP governance toolset: mirrors the REST shape, dispatches in-process through the app.
// Each tool is offered only to the session kind it can work for (ADR-280): template reads to a
// project-key session, a person's own ingestion keys to a signed-in one; template writes to neither.

import type { AuthzPermission } from "@langwatch/authorization";
import {
  type GovernanceRestApi,
  TemplateNotFoundError,
} from "@langwatch/enterprise-governance-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { type ZodRawShape, z } from "zod";

import type { GovernanceMcpKeyStanding } from "./governance-mcp-key-permission.service.ts";

/** Whether the caller holds a permission, from the process's own AuthZ graph. */
interface GovernanceMcpPermissionProbe {
  holdsOrganizationPermission(input: {
    userId: string;
    organizationId: string;
    permission: AuthzPermission;
  }): Promise<boolean>;
  /** An API key in the session's project, asked as the REST door asks it; a revoked key holds nothing. */
  holdsKeyProjectPermission(input: {
    apiKey: string;
    projectId: string;
    permission: AuthzPermission;
  }): Promise<boolean>;
  /** Read once per session: which template reads its key can be offered at all. */
  keyStandingOf(input: { apiKey: string; projectId: string }): Promise<GovernanceMcpKeyStanding>;
}

type ToolResult = Promise<{ content: { type: "text"; text: string }[] }>;

/** The narrow shape of `@langwatch/mcp-server`'s McpServer these tools register on. */
export type GovernanceMcpServer = {
  tool<Shape extends ZodRawShape>(
    name: string,
    description: string,
    inputSchema: Shape,
    cb: (args: z.infer<z.ZodObject<Shape>>) => ToolResult,
  ): unknown;
};

/** The session's organization, resolved from its project on first use and kept for the session. */
type OrganizationReader = () => Promise<string>;

/** What each REST template read asks (governance.rest.ts), asked of an API key before its tool. */
const TEMPLATE_PERMISSION = {
  list: "aiTools:view",
  get: "aiTools:manage",
} as const satisfies Record<string, AuthzPermission>;

const SURFACE = "mcp" as const;
const FORBIDDEN_PREFIX = "FORBIDDEN: ";
const OWNER_REQUIRED =
  `${FORBIDDEN_PREFIX}this call needs an API key that belongs to a person, as the API asks. ` +
  "Send a personal API key created in Settings > API Keys, or read the template in the LangWatch dashboard.";

/** An API key session's key: what it holds, asked per call, and whether a person owns it. */
type TemplateReadKey = Readonly<{
  holds: (permission: AuthzPermission) => Promise<boolean>;
  owned: boolean;
}>;

function text(value: string) {
  return { content: [{ type: "text" as const, text: value }] };
}

function json(value: unknown) {
  return text(JSON.stringify(value, null, 2));
}

type GovernanceMcpOperations = Pick<
  GovernanceRestApi,
  | "templateListForUser"
  | "templateGetByIdForMember"
  | "ingestionKeyList"
  | "ingestionKeyInstall"
  | "ingestionKeyRevoke"
>;

/** Registers the governance MCP tools on one session-scoped McpServer. */
export class GovernanceMcpToolsService {
  private constructor(
    private readonly projects: Pick<ProjectApi, "getOrganizationId">,
    private readonly governance: GovernanceMcpOperations,
    private readonly permissions: GovernanceMcpPermissionProbe,
  ) {}

  static create({
    projects,
    governance,
    permissions,
  }: {
    projects: Pick<ProjectApi, "getOrganizationId">;
    governance: GovernanceMcpOperations;
    permissions: GovernanceMcpPermissionProbe;
  }): GovernanceMcpToolsService {
    return new GovernanceMcpToolsService(projects, governance, permissions);
  }

  /**
   * The caller's organization resolves from the session's project on first use, cached per session.
   * A staff key is offered no template read: these run without the staff gate, which REST refuses
   * a staff key rather than run unrecorded (packages/api/src/rest/runtime.ts, `staffAccess`).
   */
  async register({
    server,
    projectId,
    callerUserId,
    callerApiKey,
  }: {
    server: GovernanceMcpServer;
    projectId: string;
    callerUserId: string | undefined;
    callerApiKey?: string | undefined;
  }): Promise<void> {
    let resolved: Promise<string> | undefined;
    const organization: OrganizationReader = () => {
      resolved ??= this.projects.getOrganizationId(projectId);
      return resolved;
    };
    if (callerUserId !== undefined) {
      this.registerIngestionKeys({ server, organization, userId: callerUserId });
      return;
    }
    // Templates are organization config and a person's session is capped at its project;
    // a key session has no person, so it has no ingestion keys of its own.
    if (!callerApiKey) {
      this.registerTemplateReads({ server, organization, key: undefined });
      return;
    }
    const standing = await this.permissions.keyStandingOf({ apiKey: callerApiKey, projectId });
    if (!standing.live || standing.staffAccess) return;
    const holds = (permission: AuthzPermission) =>
      this.permissions.holdsKeyProjectPermission({ apiKey: callerApiKey, projectId, permission });
    this.registerTemplateReads({ server, organization, key: { holds, owned: standing.owned } });
  }

  /** A cross-organization probe answers null, as on main, rather than naming the template. */
  private async templateOrNull(input: { id: string; organizationId: string }) {
    try {
      return await this.governance.templateGetByIdForMember(input);
    } catch (error) {
      if (error instanceof TemplateNotFoundError) return null;
      throw error;
    }
  }

  /** Runs `act` when the person holds the permission on the organization, else answers why not. */
  private async asPerson<T>({
    organization,
    userId,
    permission,
    act,
  }: {
    organization: OrganizationReader;
    userId: string;
    permission: AuthzPermission;
    act: (organizationId: string) => Promise<T>;
  }): Promise<{ refused: string } | { value: T }> {
    const organizationId = await organization();
    const allowed = await this.permissions.holdsOrganizationPermission({
      userId,
      organizationId,
      permission,
    });
    if (!allowed) {
      return {
        refused: `${FORBIDDEN_PREFIX}caller lacks permission '${permission}' on organization ${organizationId}`,
      };
    }
    return { value: await act(organizationId) };
  }

  private registerTemplateReads({
    server,
    organization,
    key,
  }: {
    server: GovernanceMcpServer;
    organization: OrganizationReader;
    key: TemplateReadKey | undefined;
  }): void {
    const refusal = async (permission: AuthzPermission, ownerRequired: boolean) => {
      if (!key) return undefined;
      // As GET /ingestion-templates/:id refuses a key no person owns (user_token_required).
      if (ownerRequired && !key.owned) return text(OWNER_REQUIRED);
      if (await key.holds(permission)) return undefined;
      return text(
        `${FORBIDDEN_PREFIX}this API key lacks permission '${permission}' on this project. ` +
          "Send a key that holds it, created in Settings > API Keys, or read the templates in the LangWatch dashboard.",
      );
    };

    server.tool(
      "governance_ingestion_templates_list",
      "List the user-visible ingestion templates for the caller's organization. Returns the union of platform-published " +
        "defaults and any org-authored rows; excludes the OTTL source. Mirrors GET /api/governance/ingestion-templates.",
      {},
      async () =>
        (await refusal(TEMPLATE_PERMISSION.list, false)) ??
        json(await this.governance.templateListForUser({ organizationId: await organization() })),
    );

    server.tool(
      "governance_ingestion_templates_get",
      "Fetch a single ingestion template by id, without the OTTL source (as in the list). Cross-org probes return null.",
      { id: z.string().describe("IngestionTemplate id") },
      async ({ id }) =>
        (await refusal(TEMPLATE_PERMISSION.get, true)) ??
        json(await this.templateOrNull({ id, organizationId: await organization() })),
    );
  }

  private registerIngestionKeys({
    server,
    organization,
    userId,
  }: {
    server: GovernanceMcpServer;
    organization: OrganizationReader;
    userId: string;
  }): void {
    const permission = "organization:view";
    server.tool(
      "governance_ingestion_keys_list",
      "List the caller's live ingestion keys (one per connected source) in their personal project. Requires a signed-in session + organization:view.",
      {},
      async () => {
        const answer = await this.asPerson({
          organization,
          userId,
          permission,
          act: (organizationId) => this.governance.ingestionKeyList({ userId, organizationId }),
        });
        return "refused" in answer ? text(answer.refused) : json(answer.value);
      },
    );

    // Create-only: an agent asking for a key for the machine it runs on must not revoke the
    // key every other machine under this login exports with. The explicit rotate is on /me.
    server.tool(
      "governance_ingestion_keys_mint",
      "Mint an ingestion key for the caller's personal project + source_type, returning the ik-lw-* token (shown " +
        "ONCE). Minting adds a key rather than replacing one, so the keys other machines already export with " +
        "keep working. source_type must match a published ingestion template named by template_id; a tool the " +
        "LangWatch CLI wraps (claude_code, codex, gemini, opencode, copilot_*) is refused here, because its key " +
        "is minted by the CLI on the machine that runs it and retired with that machine's session. Requires a signed-in " +
        "session + organization:view.",
      {
        source_type: z.string(),
        template_id: z.string().optional(),
      },
      async ({ source_type, template_id }) => {
        const answer = await this.asPerson({
          organization,
          userId,
          permission,
          act: (organizationId) =>
            this.governance.ingestionKeyInstall({
              userId,
              organizationId,
              sourceType: source_type,
              ingestionTemplateId: template_id ?? null,
              surface: SURFACE,
            }),
        });
        return "refused" in answer ? text(answer.refused) : json(answer.value);
      },
    );

    // Answers main's plain-text line rather than JSON.
    server.tool(
      "governance_ingestion_keys_revoke",
      "Revoke one of the caller's own ingestion keys by api_key_id (from governance_ingestion_keys_list). The " +
        "token stops authorizing trace writes from that moment; past traces stay. Idempotent: a key already revoked " +
        "stays revoked. Another person's key answers ingestion_key_not_found. Requires a signed-in session " +
        "+ organization:view.",
      { api_key_id: z.string() },
      async ({ api_key_id }) => {
        const answer = await this.asPerson({
          organization,
          userId,
          permission,
          act: (organizationId) =>
            this.governance.ingestionKeyRevoke({
              userId,
              organizationId,
              apiKeyId: api_key_id,
              surface: SURFACE,
            }),
        });
        return "refused" in answer ? text(answer.refused) : text(`revoked ${api_key_id}`);
      },
    );
  }
}

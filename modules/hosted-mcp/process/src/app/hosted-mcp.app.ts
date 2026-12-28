import { ApiKeyApi } from "@langwatch/api-key-contract";
import { AuthApi } from "@langwatch/auth-contract";
import { AuthzApi } from "@langwatch/authz-contract";
import { GovernanceRestApi } from "@langwatch/enterprise-governance-contract";
import { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import {
  HostedMcpApi,
  type HostedMcpApiContract,
  hostedMcpConfig,
  type HostedMcpServerConfig,
} from "@langwatch/hosted-mcp-contract";
import type { FeatureSetup } from "@langwatch/process";
import { ProjectApi } from "@langwatch/project-contract";

import type { HostedMcpRepositories } from "../repositories/hosted-mcp.repositories.ts";
import type { McpAuthorizeAnswer } from "../rules/mcp-authorize.rules.ts";
import { AuthzMcpSessionGrantService } from "../services/authz-mcp-session-grant.service.ts";
import { McpAuthorizationService } from "../services/mcp-authorization.service.ts";
import { McpEndpointService, type McpHandler } from "../services/mcp-endpoint.service.ts";
import type { McpCliSessions } from "../services/mcp-oauth-token.service.ts";
import { ProjectMcpProjectLookupService } from "../services/project-mcp-project-lookup.service.ts";
import { ResolvedMcpClientAddressService } from "../services/resolved-mcp-client-address.service.ts";
import type { McpAuthorizeApi } from "../transport/mcp-authorize.rest.ts";

/** Everything the hosted MCP endpoint needs from the process that mounts it. */
type HostedMcpDependencies = Readonly<{
  /** Session records, OAuth codes and clients, from one tier. */
  repositories: HostedMcpRepositories;
  projects: Pick<ProjectMcpProjectLookupService, "resolveLiveProjectByApiKey">;
  /** Required, not optional: an unwired re-check is a token that never expires. */
  grants: Pick<AuthzMcpSessionGrantService, "stillGranted">;
  /** Mints, rotates and reads the person-bound, project-capped sessions an approval opens. */
  cliSessions: McpCliSessions;
  address: Pick<ResolvedMcpClientAddressService, "clientIp">;
  /** Absent installs no extra tools. */
  sessionTools?: Pick<GovernanceRestApi, "registerMcpTools"> | undefined;
  /** The public origin the MCP client is told to come back to. */
  baseHost: string;
}>;

type HostedMcpDependenciesMap = Readonly<{
  /** The project an approval names, for the consent step. */
  projects: typeof ProjectApi;
  /** Resolves an MCP bearer key to its project, the one lookup the REST door asks too. */
  apiKeys: typeof ApiKeyApi;
  /** Re-checks the grant an OAuth bearer came from, and says what is closed to a legacy key. */
  authorization: typeof AuthzApi;
  /** Issues and reads the access and refresh tokens an MCP sign-in answers. */
  sessions: typeof AuthApi;
  /** Installs governance's tools on each session (Alex, 2026-09-27). */
  governance: typeof GovernanceRestApi;
  /** Which projects' legacy keys keep full access (`legacy_project_key_full_access`). */
  featureFlags: typeof FeatureFlagApi;
}>;

type HostedMcpSetup = FeatureSetup<
  HostedMcpDependenciesMap,
  HostedMcpServerConfig,
  HostedMcpRepositories
>;

/** Owns the hosted MCP session transport's collaborators for one process. */
export class HostedMcpModule implements HostedMcpApiContract, McpAuthorizeApi {
  static readonly contract = HostedMcpApi;
  static readonly dependencies: HostedMcpDependenciesMap = {
    projects: ProjectApi,
    apiKeys: ApiKeyApi,
    authorization: AuthzApi,
    sessions: AuthApi,
    governance: GovernanceRestApi,
    featureFlags: FeatureFlagApi,
  };
  static readonly config = hostedMcpConfig;

  #dependencies: HostedMcpDependencies;
  /** The consent page's approval step; absent where a suite composed the endpoint alone. */
  #authorization: McpAuthorizationService | undefined;

  private constructor(
    dependencies: HostedMcpDependencies,
    authorization: McpAuthorizationService | undefined,
  ) {
    this.#dependencies = dependencies;
    this.#authorization = authorization;
  }

  /** Refuses by name: a deployment naming no `BASE_HOST` cannot mount MCP. */
  static create({ dependencies, config, repositories }: HostedMcpSetup): HostedMcpModule {
    if (config.publicBaseUrl === undefined) {
      throw new Error(
        "The hosted MCP endpoint needs a public base URL, but this deployment named no BASE_HOST",
      );
    }

    const { projects, authorization } = dependencies;
    const approvals = McpAuthorizationService.create({
      collaborators: {
        findProject: async ({ projectId }) => {
          const project = await projects.findById(projectId);
          return (
            project && {
              id: project.id,
              organizationId: await projects.getOrganizationId(projectId),
              kind: project.kind,
              archivedAt: project.archivedAt,
            }
          );
        },
        mayApprove: ({ approver, projectId, permission }) =>
          authorization.hasPermission({ userId: approver.user.id, projectId, permission }),
        isDemoProject: (input) => authorization.isDemoProject(input),
        clients: repositories.oauthClients,
        codes: repositories.oauthTokens,
      },
    });

    return new HostedMcpModule(
      {
        repositories,
        projects: ProjectMcpProjectLookupService.create({
          apiKeys: dependencies.apiKeys,
          authorization,
          featureFlags: dependencies.featureFlags,
        }),
        grants: AuthzMcpSessionGrantService.create({ authorization: dependencies.authorization }),
        cliSessions: dependencies.sessions,
        address: ResolvedMcpClientAddressService.create(),
        baseHost: config.publicBaseUrl,
        sessionTools: dependencies.governance,
      },
      approvals,
    );
  }

  /** The app over collaborators already built, as a suite or another composition holds them. */
  static fromDependencies(dependencies: HostedMcpDependencies): HostedMcpModule {
    return new HostedMcpModule(dependencies, undefined);
  }

  /** `POST /api/mcp/authorize`, main's approval step of the hosted MCP OAuth flow. */
  authorize(input: { approverId: string | undefined; raw: string }): Promise<McpAuthorizeAnswer> {
    if (!this.#authorization) {
      throw new Error("This hosted MCP app was composed without its approval step");
    }
    return this.#authorization.authorize(input);
  }

  /** A fresh endpoint, with its own sessions, caches and reaper, over this app's repositories. */
  createHandler(): McpHandler {
    const { repositories, ...collaborators } = this.#dependencies;
    return McpEndpointService.create({
      ...collaborators,
      sessionRecords: repositories.sessions,
      oauthTokenRecords: repositories.oauthTokens,
      oauthClients: repositories.oauthClients,
    });
  }
}

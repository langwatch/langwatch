/**
 * The procedures this package calls, and the hooks that call them. HAND-WRITTEN FOR NOW, MEANT
 * TO BE GENERATED, exactly as every other feature family's map says of itself: the procedure is
 * mounted by the process, and the router type does not exist until a process instantiates one.
 */

import type { AgentType } from "@langwatch/agent-contract";
import { createModuleApi, type ContractApiMap } from "@langwatch/api/web";
import type { AuthzOwnStanding, AuthzOwnStandingInput } from "@langwatch/authz-contract";
import type { identityTrpc } from "@langwatch/identity-contract";
import type { OpsApiGetBadgeCountsOutput } from "@langwatch/ops-contract";
import type {
  ProjectPersonalPrivacy,
  ProjectPersonalPrivacyInput,
} from "@langwatch/project-contract";

export type NavigationHomeResolution = {
  destination: string;
  isOverride: boolean;
  intentPinned: boolean;
  governanceUiEnabled: boolean;
};

/**
 * The dashboard contract's `homeProduct`, spelled out: importing it from the analytics client
 * would pull that package into every procedure map's type graph (ADR-130).
 */
type BoardHomeProduct = "llm-ops" | "me" | "gateway" | "governance";

export type NavigationApiMap = ContractApiMap<typeof identityTrpc> & {
  organization: {
    /**
     * The workspace graph the switcher offers and the landing decision reads.
     */
    getAll: {
      query: {
        input: { isDemo: boolean };
        output: {
          id: string;
          name: string;
          slug: string;
          members?: { role: string }[];
          teams: {
            id: string;
            name: string;
            isPersonal?: boolean | null;
            /**
             * Whose personal workspace a personal team is. A `Team` column the procedure
             * already returns; the chrome reads it to tell the reader's own workspace from
             * somebody else's, opened with administrative reach.
             */
            ownerUserId?: string | null;
            members?: { userId: string }[];
            projects: {
              id: string;
              name: string;
              slug: string;
              /**
               * `Project` columns the procedure already returns. The project
               * column offers a Sessions and a Pull requests destination only
               * while these are recent (`coding-agent-activity`).
               */
              lastCodingAgentSessionAt?: string | null;
              lastCodingAgentPullRequestAt?: string | null;
            }[];
          }[];
        }[];
      };
    };
  };

  governance: {
    /** Which `/` destination the authenticated reader lands on. */
    resolveHome: {
      query: {
        input: { organizationId: string };
        output: NavigationHomeResolution;
      };
    };

    /**
     * Records that an administrator opened somebody else's workspace. The shell's page body
     * fires it once per project the administrator drills into, which is the only place the
     * product knows a cross-scope read happened at all.
     */
    recordWorkspaceView: {
      mutation: {
        input: {
          organizationId: string;
          targetTeamId: string;
          kind: "personal";
          workspaceLabel: string;
        };
        output: unknown;
      };
    };
  };

  limits: {
    /**
     * The organization's plan and what it has spent this month.
     */
    getUsage: {
      query: {
        input: { organizationId: string };
        output: {
          activePlan: {
            type?: string;
            free: boolean;
            maxMessagesPerMonth: number;
            /** A failed payment's banner outranks the seat banner while this is true. */
            paymentFailed?: boolean;
            /** Set while the organization is over its plan and new traces are withheld. */
            overPlan?: { sinceMs: number; members: number; maxMembers: number } | null;
          };
          currentMonthMessagesCount: number | null;
          currentMonthCost: number;
          maxMonthlyUsageLimit: number;
          usageUnit?: string;
          messageLimitInfo?: { status: string; message: string };
          /** Seats used against the plan; "exceeded" once a shrunk plan no longer covers them. */
          seatLimitInfo?: { status: string; message: string };
        };
      };
    };
  };

  project: {
    /** Whether somebody else's personal project is closed, and what may be said (ADR-272). */
    personalPrivacy: {
      query: { input: ProjectPersonalPrivacyInput; output: ProjectPersonalPrivacy };
    };
  };

  annotation: {
    /** The badge on the Annotations entry: how many items still want a look. */
    getPendingItemsCount: {
      query: { input: { projectId: string }; output: { count: number } };
    };
  };

  personalWorkspaceFeatures: {
    /**
     * Which library entries the reader unlocked in their personal workspace. Default-empty
     * rather than default-on: an existing reader sees Traces alone until the bundle is turned
     * on in `/coding-agents/configure`.
     */
    get: {
      query: {
        input: { projectId: string };
        output: {
          evaluations?: boolean;
          datasets?: boolean;
          annotations?: boolean;
          automations?: boolean;
        };
      };
    };
  };

  featureFlag: {
    /**
     * One flag, answered for several organizations at once. The organization switch needs the
     * TARGET organization's reachable products before it can pick a landing address, and a
     * per-organization flag read is the only gate resolvable from the top bar.
     */
    isEnabledForEachOrganization: {
      query: {
        input: { flag: string; organizationIds: string[] };
        output: { enabledByOrganizationId?: Record<string, boolean> };
      };
    };
  };

  authz: {
    /** The reader's own permissions in a named project, as the server resolves them. */
    effectivePermissions: {
      query: { input: AuthzOwnStandingInput; output: AuthzOwnStanding };
    };
  };

  user: {
    /** Whether the reader still owes their organization an SSO link. */
    getSsoStatus: {
      query: { input: Record<string, never>; output: { pendingSsoSetup?: boolean } };
    };
  };

  agents: {
    /**
     * Every agent in the project, with the one field that decides its address.
     */
    getAll: {
      query: {
        input: { projectId: string };
        output: { id: string; name: string; type: AgentType }[];
      };
    };
  };

  workflow: {
    getAll: {
      query: { input: { projectId: string }; output: { id: string; name: string }[] };
    };
    /** Whether a workflow exists that is not only an agent's or an evaluator's graph. */
    hasStandalone: {
      query: { input: { projectId: string }; output: boolean };
    };
  };

  boards: {
    /** Every board the reader may open across the organization, by name in Quick Search. */
    listInOrganization: {
      query: {
        input: { organizationId: string };
        output: {
          id: string;
          name: string;
          scope: "PRIVATE" | "PROJECT" | "ORGANIZATION";
          /** Null for a board made at the top of Dashboards, which belongs to no product. */
          homeProduct: BoardHomeProduct | null;
          /** The storing project, where the reader may read it; internal with no product. */
          project: { name: string } | null;
          /** Where the board opens; null when no project the reader reads can show it. */
          openProject: { slug: string } | null;
          /** The author's display name; null when there is none to name. */
          ownerName: string | null;
        }[];
      };
    };
    /**
     * The board a Dashboards address opens, by the library's rule (ADR-002): the shell draws its
     * home product's chrome, and a project pick keeps it open unless its project owns its view.
     */
    resolve: {
      query: {
        input: { organizationId: string; dashboardId: string };
        output: {
          /** Null for a board made at the top of Dashboards, which belongs to no product. */
          homeProduct: BoardHomeProduct | null;
          scope: string;
          /** The storing project, where the reader may read it; internal with no product. */
          project: {
            id: string;
            slug: string;
            isOwnPersonal?: true | undefined;
            isOthersPersonal?: true | undefined;
          } | null;
        };
      };
    };
  };

  ops: {
    /**
     * The operations attention badge: blocked groups plus dead-lettered jobs. THE SEGMENT NAME
     * IS LOAD-BEARING here for a second reason.
     * ADR-004 seals a frontend feature off from another feature's web package:
     */
    getBadgeCounts: {
      query: { input: undefined; output: OpsApiGetBadgeCountsOutput };
    };
  };
};

export const navigationApi = createModuleApi<NavigationApiMap>();

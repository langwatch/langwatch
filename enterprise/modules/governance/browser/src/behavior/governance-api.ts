// Hand-written governance procedures (meant to be generated).
// Segment names load-bearing (mount points, cache keys); only ADR-004 exception.

import { createModuleApi, type ContractApiMap, type OutputsFromMap } from "@langwatch/api/web";
import type {
  activityMonitorTrpc,
  aiToolsTrpc,
  governanceAgentsTrpc,
  governanceRegistryTrpc,
  governanceCostTrpc,
  governanceKillSwitchTrpc,
  governancePeopleTrpc,
  sessionPolicyTrpc,
  AnomalyRule,
  AnomalyRuleScope,
  AnomalyRuleSeverity,
  AnomalyRuleStatus,
  Department,
  GovernanceActorWorkspace,
  GovernanceIngestionSourceType,
  GovernanceWriteAcknowledged,
  IngestionTemplate,
  OttlStarterTemplate,
  OttlValidationResult,
  QuarantineFillStats,
  TestAgentListingResult,
  SecurityLakeCallers,
  SecurityLakeConnectionTest,
  SecurityLakeConnectionTestRequest,
  SecurityLakeSource,
  SecurityLakeSourceCreateRequest,
  SecurityLakeSourceHealth,
  SecurityLakeSourceUpdateRequest,
} from "@langwatch/enterprise-governance-contract";
import type * as enterpriseGovernanceContractModule from "@langwatch/enterprise-governance-contract";
import type {
  ProjectPersonalPrivacy,
  ProjectPersonalPrivacyInput,
} from "@langwatch/project-contract";

// Wire DTO: adds hasPollerCursor and traceProjectArchived.
// Named View not Source to avoid confusion with server row.
export type GovernanceIngestionSourceView = {
  id: string;
  organizationId: string;
  teamId: string | null;
  sourceType: string;
  name: string;
  description: string | null;
  parserConfig: Record<string, unknown>;
  hasPollerCursor: boolean;
  pullSchedule: string | null;
  status: string;
  traceProjectId: string | null;
  traceProjectArchived: boolean;
  lastEventAt: string | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
  createdById: string | null;
  errorCount: number;
  lastRunCompleteness: "complete" | "truncated" | null;
  pullStatus: {
    lastRunAt: string | null;
    outcome: string | null;
    error: string | null;
    backfillThrough: string | null;
    hasMore: boolean | null;
  } | null;
  /** What the adapter refuses about the stored configuration; absent on an older fixture. */
  configComplaints?: readonly string[];
  lastSuccessAt: string | null;
};

export type GovernanceDepartmentView = Omit<Department, "createdAt" | "updatedAt"> & {
  createdAt: string;
  updatedAt: string;
};

/**
 * A source together with its ingest secret, which the two mutations that mint
 * one return exactly once. Nothing reads the secret back afterwards, so the UI
 * has to surface it before it navigates away.
 */
export type GovernanceIngestionSourceCreated = {
  source: GovernanceIngestionSourceView;
  ingestSecret: string;
};

/** The organization's session-lifetime policy. Zero days means unbounded. */

// Procedures: hand-written (meant to be generated from mounted router).
// Segment names load-bearing (mount points, cache keys); inputs are z.input, dates are ISO strings.
// Organization graph view: org, teams, projects (shares cache with app shell).
export type GovernanceOrganizationGraph = {
  id: string;
  name: string;
  slug: string;
  teams: {
    id: string;
    name: string;
    slug: string;
    projects: { id: string; name: string; slug: string }[];
  }[];
};

export type GovernanceApiMap = ContractApiMap<typeof activityMonitorTrpc> &
  ContractApiMap<typeof sessionPolicyTrpc> &
  ContractApiMap<typeof governancePeopleTrpc> &
  ContractApiMap<typeof governanceAgentsTrpc> &
  ContractApiMap<typeof governanceRegistryTrpc> &
  ContractApiMap<typeof aiToolsTrpc> &
  ContractApiMap<typeof governanceCostTrpc> &
  ContractApiMap<typeof governanceKillSwitchTrpc> & {
    modelProvider: {
      getResolvedDefault: {
        query: {
          input: { projectId: string; featureKey: string };
          output: { model: string | null };
        };
      };
    };
    langy: {
      modelsAllowed: {
        query: {
          input: { projectId: string };
          output: { modelsAllowed: string[] };
        };
      };
    };
    anomalyRules: {
      list: {
        query: { input: { organizationId: string }; output: AnomalyRule[] };
      };
      create: {
        mutation: {
          input: {
            organizationId: string;
            name: string;
            description?: string | null;
            severity: AnomalyRuleSeverity;
            ruleType: string;
            scope: AnomalyRuleScope;
            scopeId: string;
            thresholdConfig?: Record<string, unknown>;
            destinationConfig?: Record<string, unknown>;
            status?: AnomalyRuleStatus;
          };
          output: AnomalyRule;
        };
      };
      update: {
        mutation: {
          input: {
            organizationId: string;
            id: string;
            name?: string;
            description?: string | null;
            severity?: AnomalyRuleSeverity;
            ruleType?: string;
            scope?: AnomalyRuleScope;
            scopeId?: string;
            thresholdConfig?: Record<string, unknown>;
            destinationConfig?: Record<string, unknown>;
            status?: AnomalyRuleStatus;
          };
          output: AnomalyRule;
        };
      };
      archive: {
        mutation: {
          input: { organizationId: string; id: string };
          output: AnomalyRule;
        };
      };
    };

    departments: {
      list: {
        query: { input: { organizationId: string }; output: GovernanceDepartmentView[] };
      };
      assignments: {
        query: {
          input: { organizationId: string };
          output: enterpriseGovernanceContractModule.DepartmentAssignments;
        };
      };
      create: {
        mutation: {
          input: { organizationId: string; name: string };
          output: Department;
        };
      };
      rename: {
        mutation: {
          input: { organizationId: string; id: string; name: string };
          output: Department;
        };
      };
      archive: {
        mutation: {
          input: { organizationId: string; id: string };
          output: GovernanceWriteAcknowledged;
        };
      };
      assignUser: {
        mutation: {
          input: { organizationId: string; userId: string; departmentId: string | null };
          output: GovernanceWriteAcknowledged;
        };
      };
    };

    governance: {
      quarantineFillStats: {
        query: {
          input: {
            organizationId: string;
            windowSeconds?: number;
            threshold?: number;
          };
          output: QuarantineFillStats;
        };
      };
      /**
       * Null covers every miss: the token names nobody, the person it names is
       * not in this organization, or they have no personal workspace yet. The
       * three stay indistinguishable so the answer never enumerates who exists.
       */
      resolveActorPersonalProject: {
        query: {
          input: { organizationId: string; actor: string };
          output: GovernanceActorWorkspace | null;
        };
      };
    };

    project: {
      /** Whether a personal project is closed to the reader (ADR-272). */
      personalPrivacy: {
        query: { input: ProjectPersonalPrivacyInput; output: ProjectPersonalPrivacy };
      };
    };

    ingestionSources: {
      securityLakeCreate: {
        mutation: {
          input: { organizationId: string } & SecurityLakeSourceCreateRequest;
          output: SecurityLakeSource;
        };
      };
      securityLakeUpdate: {
        mutation: {
          input: { organizationId: string; id: string } & SecurityLakeSourceUpdateRequest;
          output: SecurityLakeSource;
        };
      };
      securityLakeGet: {
        query: {
          input: { organizationId: string; id: string };
          output: SecurityLakeSource;
        };
      };
      securityLakeTestConnection: {
        mutation: {
          input: { organizationId: string; id: string } & SecurityLakeConnectionTestRequest;
          output: SecurityLakeConnectionTest;
        };
      };
      securityLakeHealth: {
        query: {
          input: { organizationId: string; id: string };
          output: SecurityLakeSourceHealth;
        };
      };
      securityLakeCallersWithoutTraces: {
        query: {
          input: { organizationId: string };
          output: SecurityLakeCallers;
        };
      };
      list: {
        query: {
          input: { organizationId: string };
          output: GovernanceIngestionSourceView[];
        };
      };
      get: {
        query: {
          input: { organizationId: string; id: string };
          output: GovernanceIngestionSourceView;
        };
      };
      create: {
        mutation: {
          input: {
            organizationId: string;
            teamId?: string | null;
            sourceType: GovernanceIngestionSourceType;
            name: string;
            description?: string | null;
            parserConfig?: Record<string, unknown>;
            pullConfig?: Record<string, unknown> | null;
            pullSchedule?: string | null;
            traceProjectId?: string | null;
          };
          output: GovernanceIngestionSourceCreated;
        };
      };
      update: {
        mutation: {
          input: {
            organizationId: string;
            id: string;
            name?: string;
            description?: string | null;
            parserConfig?: Record<string, unknown>;
            status?: "active" | "disabled" | "awaiting_first_event";
            teamId?: string | null;
            pullSchedule?: string | null;
            traceProjectId?: string | null;
          };
          output: GovernanceIngestionSourceView;
        };
      };
      archive: {
        mutation: {
          input: { organizationId: string; id: string };
          output: GovernanceIngestionSourceView;
        };
      };
      rotateSecret: {
        mutation: {
          input: { organizationId: string; id: string };
          output: GovernanceIngestionSourceCreated;
        };
      };
      ottlStarter: {
        query: {
          input: { organizationId: string; sourceType: string };
          output: OttlStarterTemplate;
        };
      };
      validateOttl: {
        mutation: {
          input: { organizationId: string; statements: string[] };
          output: OttlValidationResult;
        };
      };
      testAgentListing: {
        mutation: {
          input: {
            organizationId: string;
            sourceType: GovernanceIngestionSourceType;
            config: Record<string, unknown>;
            credentials?: Record<string, string>;
          };
          output: TestAgentListingResult;
        };
      };
      testAgentListingForSource: {
        mutation: {
          input: { organizationId: string; sourceId: string };
          output: TestAgentListingResult;
        };
      };
    };

    ingestionTemplates: {
      adminList: {
        query: { input: { organizationId: string }; output: IngestionTemplate[] };
      };
      get: {
        query: {
          input: { organizationId: string; id: string };
          output: IngestionTemplate;
        };
      };
      create: {
        mutation: {
          input: {
            organizationId: string;
            sourceType: string;
            displayName: string;
            description?: string;
            iconAsset?: string;
            credentialSchema?: "otlp_token" | "static_api_key" | "agent_id" | null;
            ottlRules?: string;
          };
          output: IngestionTemplate;
        };
      };
      archive: {
        mutation: {
          input: { organizationId: string; id: string };
          output: GovernanceWriteAcknowledged;
        };
      };
      cloneFromPlatform: {
        mutation: {
          input: { organizationId: string; sourceTemplateId: string };
          output: IngestionTemplate;
        };
      };
      updateOttlRules: {
        mutation: {
          input: { organizationId: string; id: string; ottlRules: string };
          output: IngestionTemplate;
        };
      };
    };

    organization: {
      getScopeGraph: {
        query: {
          input: Record<string, never>;
          output: GovernanceOrganizationGraph[];
        };
      };
    };

    plan: {
      getActivePlan: {
        query: {
          input: { organizationId: string };
          output: { type: string };
        };
      };
    };
  };

// Governance tRPC hooks (shares cache with app proxy via createModuleApi).
export const governanceApi = createModuleApi<GovernanceApiMap>();

// RouterOutputs: same shape as screens use, so type aliases stay unchanged.
export type RouterOutputs = OutputsFromMap<GovernanceApiMap>;

/**
 * The name the screens call it by — they were written against the
 * application's `api` proxy and moved unchanged; the import line is what
 * tells them which one they have.
 */
export const api = governanceApi;

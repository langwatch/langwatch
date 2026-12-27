import { AuthUnavailableError } from "@langwatch/auth-contract";
import type { User } from "@langwatch/organization-contract";
import type { StoredObjectStorageDestination } from "@langwatch/stored-object-contract";
import { Temporal } from "@langwatch/time";

import type { UsageReportPeers } from "../../usage-report-collection.service.ts";

/** A figure one owner module counts, as a row on the day it happened. */
export type IngestedFigure =
  | "traces"
  | "spans"
  | "scenario_runs"
  | "instant_eval_runs"
  | "instant_eval_judgments"
  | "instant_eval_judged_results"
  | "coding_agent_sessions"
  | "online_evaluations"
  | "gateway";

export interface IngestedRow {
  readonly projectId: string;
  readonly figure: IngestedFigure;
  readonly at: number;
  readonly costUsd?: number;
  /** The kind of evaluator an online evaluation ran on, and how the run ended if not answered. */
  readonly engine?: string;
  readonly ended?: "failed" | "skipped";
}

/** The install as its owner modules would count it, held in memory. */
export class UsageReportWorld {
  readonly projectsByOrganization = new Map<string, string[]>();
  readonly rows: IngestedRow[] = [];
  emailDomains: Record<string, number> = {};
  readonly membersByOrganization = new Map<string, string[]>();
  readonly emailsByUser = new Map<string, string>();
  readonly signedInUserIds = new Set<string>();
  /** Projects whose organization keeps its Instant Evals results: only they count judged ones. */
  readonly judgedResultsReleasedProjectIds = new Set<string>();
  /** The sign-in mode auth names; absent reads as a process that composes none. */
  authProvider: string | undefined = "email";
  mailProvider: string | undefined = undefined;
  storageDestination: StoredObjectStorageDestination = { kind: "file", root: "/var/lib/langwatch" };

  static create(): UsageReportWorld {
    return new UsageReportWorld();
  }

  /** Every owner, each answering from this world through its own `countUsage`. */
  peers(): UsageReportPeers {
    const count =
      (figure: IngestedFigure) => (input: { projectIds: readonly string[]; since?: number }) =>
        this.matching(figure, input);
    const first = (figure: IngestedFigure, projectIds: readonly string[]) => {
      const days = this.matching(figure, { projectIds }).map((row) => row.at);
      return days.length === 0 ? undefined : Math.min(...days);
    };
    return {
      organizations: {
        countUsage: async () => ({ members: 1, teams: 1, ssoProviders: [] }),
        getAllMembers: async ({ organizationId }) =>
          (this.membersByOrganization.get(organizationId) ?? []).map(member),
      },
      projects: {
        listIdsByOrganization: async ({ organizationId }) =>
          this.projectsByOrganization.get(organizationId) ?? [],
        countUsage: async () => ({ projects: 0, updatedProjects: 0 }),
      },
      users: {
        countUsage: async () => ({ emailDomains: this.emailDomains }),
        countUsageForMembers: async ({ memberUserIds }) => {
          const emailDomains: Record<string, number> = {};
          for (const userId of memberUserIds) {
            const domain = this.emailsByUser.get(userId)?.split("@")[1];
            if (domain) emailDomains[domain] = (emailDomains[domain] ?? 0) + 1;
          }
          return { emailDomains };
        },
      },
      auth: {
        countUsage: async () => ({ signedInUsers: 0 }),
        countUsageForMembers: async ({ memberUserIds }) => ({
          signedInUsers: memberUserIds.filter((userId) => this.signedInUserIds.has(userId)).length,
        }),
        resolveAuthProvider: async () => {
          if (this.authProvider === undefined) {
            throw new AuthUnavailableError({ capability: "sign-in mode", processName: "test" });
          }
          return this.authProvider;
        },
      },
      datasets: {
        countUsage: async () => ({ datasets: 0, datasetRecords: 0, batchEvaluations: 0 }),
      },
      annotations: {
        countUsage: async () => ({
          annotations: 0,
          annotationQueues: 0,
          annotationQueueItems: 0,
          annotationScores: 0,
        }),
      },
      monitors: { countUsage: async () => ({ monitors: 0 }) },
      experiments: { countUsage: async () => ({ experiments: 0 }) },
      prompts: { countUsage: async () => ({ prompts: 0 }) },
      workflows: { countUsage: async () => ({ workflows: 0 }) },
      automations: { countUsage: async () => ({ triggers: 0 }) },
      github: { countUsage: async () => ({ pullRequests: 0 }) },
      langy: { countUsage: async () => ({ turns: 0, activeUsers: 0 }) },
      dashboards: { countUsage: async () => ({ builderCharts: 0, charts: 0 }) },
      modelProviders: { countUsage: async () => ({ providers: [] }) },
      traces: {
        countUsage: async (input) => ({
          traces: count("traces")(input).length,
          spans: count("spans")(input).length,
        }),
      },
      scenarios: {
        countUsage: async (input) => ({ runs: count("scenario_runs")(input).length }),
      },
      instantEvals: {
        countUsage: async (input) => {
          const firstRunAt = first("instant_eval_runs", input.projectIds);
          const released = input.projectIds.filter((projectId) =>
            this.judgedResultsReleasedProjectIds.has(projectId),
          );
          return {
            runs: count("instant_eval_runs")(input).length,
            judgments: count("instant_eval_judgments")(input).length,
            ...(firstRunAt === undefined ? {} : { firstRunAt }),
            ...(released.length === 0
              ? {}
              : {
                  judgedResults: count("instant_eval_judged_results")({
                    ...input,
                    projectIds: released,
                  }).length,
                }),
          };
        },
      },
      codingAgents: {
        countUsage: async (input) => {
          const firstSessionAt = first("coding_agent_sessions", input.projectIds);
          return {
            sessions: count("coding_agent_sessions")(input).length,
            ...(firstSessionAt === undefined ? {} : { firstSessionAt }),
          };
        },
      },
      evaluations: {
        countUsage: async (input) => {
          const rows = count("online_evaluations")(input);
          const tally = (counted: readonly IngestedRow[]) => ({
            runs: counted.filter((row) => row.ended !== "skipped").length,
            errors: counted.filter((row) => row.ended === "failed").length,
            skipped: counted.filter((row) => row.ended === "skipped").length,
          });
          const engines = [...new Set(rows.map((row) => row.engine ?? "other"))];
          return {
            ...tally(rows),
            byEngine: Object.fromEntries(
              engines.map((engine) => [
                engine,
                tally(rows.filter((row) => (row.engine ?? "other") === engine)),
              ]),
            ),
          };
        },
      },
      gateway: {
        countUsage: async (input) => {
          const rows = count("gateway")(input);
          const firstRequestAt = first("gateway", input.projectIds);
          return {
            requests: rows.length,
            spendUsd: rows.reduce((sum, row) => sum + (row.costUsd ?? 0), 0),
            ...(firstRequestAt === undefined ? {} : { firstRequestAt }),
          };
        },
      },
      mail: {
        getMailDelivery: async () => ({
          ...(this.mailProvider === undefined ? {} : { provider: this.mailProvider }),
          smtpConfigured: this.mailProvider === "smtp",
          smtpSendsCredentials: false,
          misconfigured: false,
        }),
      },
      storage: { getStorageDestination: async () => this.storageDestination },
    };
  }

  private matching(
    figure: IngestedFigure,
    { projectIds, since }: { projectIds: readonly string[]; since?: number },
  ): IngestedRow[] {
    return this.rows.filter(
      (row) =>
        row.figure === figure &&
        projectIds.includes(row.projectId) &&
        (since === undefined || row.at >= since),
    );
  }
}

/** An active member row, as the organization module answers one. */
function member(id: string): User {
  return {
    id,
    name: null,
    email: null,
    emailVerified: true,
    image: null,
    pendingSsoSetup: false,
    userHashKey: null,
    twoFactorEnabled: false,
    createdAt: Temporal.Instant.fromEpochMilliseconds(0),
    updatedAt: Temporal.Instant.fromEpochMilliseconds(0),
    lastLoginAt: null,
    deactivatedAt: null,
    lastHomePath: null,
    tracesExplorerTourDismissedAt: null,
    passkeyNudgeDismissedAt: null,
  };
}

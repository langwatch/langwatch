/**
 * Procedures and hooks. Monitors read from contract; segment names are
 * cache-key load-bearing per ADR-004.
 */

import { createModuleApi, type ContractApiMap } from "@langwatch/api/web";
import type { dataPrivacyTrpc } from "@langwatch/data-privacy-contract";
import type { currencyTrpc } from "@langwatch/enterprise-billing-contract";
import type { planTrpc } from "@langwatch/entitlement-contract";
import type { evaluationReviewTrpc, evaluationTrpc } from "@langwatch/evaluation-contract";
import type { evaluatorTrpc } from "@langwatch/evaluator-contract";
import type { modelProviderTrpc } from "@langwatch/model-provider-contract";
import type { monitorTrpc } from "@langwatch/monitor-contract";
import type { tracesTrpc } from "@langwatch/trace-contract";

/** One experiment, as the legacy-wizard check reads it. */
export type MonitorExperimentRow = {
  id: string;
  slug: string;
  workbenchState: unknown;
};

/**
 * The procedures this package borrows from other namespaces. A procedure map
 * names STRINGS, so borrowing one costs nothing; `cross-feature` exempts a
 * contract by construction.
 */
type BorrowedProcedures = {
  organization: {
    /**
     * The organization graph the shell holds, fetched once for the document per
     * cache key.
     */
    getAll: {
      query: {
        input: { isDemo: boolean };
        output: {
          id: string;
          name: string;
          teams: {
            id: string;
            name: string;
            members?: {
              userId: string;
              role: string;
              assignedRole?: { permissions?: unknown } | null;
            }[];
            projects: { id: string; name: string; slug: string }[];
          }[];
        }[];
      };
    };
  };

  user: {
    /** Which page tours the member closed, read so the editor's opens once for each. */
    getDismissedTours: {
      query: { input: Record<string, never>; output: { tours: string[] } };
    };
    dismissTour: {
      mutation: { input: { tour: "online_evaluation_editor" }; output: { tours: string[] } };
    };
  };

  instantEval: {
    /** Read for one answer: whether LangWatch's hosted decision model is released. */
    access: {
      query: { input: { projectId: string }; output: { hostedReleased: boolean } };
    };
  };

  experiments: {
    /**
     * Every experiment in the project, read for ONE answer: which monitors were
     * authored in the legacy evaluation wizard, whose Edit opens the workbench
     * rather than the online evaluation drawer.
     */
    getAllByProjectId: {
      query: { input: { projectId: string }; output: MonitorExperimentRow[] };
    };
  };
};

/** Everything this family calls: its namespace, the contracts it reads and the borrowed ones. */
export type MonitorApiMap = ContractApiMap<typeof monitorTrpc> &
  ContractApiMap<typeof evaluationTrpc> &
  ContractApiMap<typeof evaluationReviewTrpc> &
  ContractApiMap<typeof evaluatorTrpc> &
  ContractApiMap<typeof modelProviderTrpc> &
  ContractApiMap<typeof dataPrivacyTrpc> &
  ContractApiMap<typeof tracesTrpc> &
  ContractApiMap<typeof planTrpc> &
  ContractApiMap<typeof currencyTrpc> &
  BorrowedProcedures;

/**
 * The monitor family's typed tRPC hooks. Same machinery, same transport and
 * same React Query cache as the application's `api` proxy — see
 * `createModuleApi` for why separate instances still share cache entries.
 */
export const monitorApi = createModuleApi<MonitorApiMap>();

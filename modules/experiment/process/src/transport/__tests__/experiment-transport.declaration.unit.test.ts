/**
 * The pinned experiment wire: twenty tRPC procedures and sixteen REST routes
 * with their origin/main names, kinds and permissions.
 * Spec: modules/experiment/specs/experiment-service.feature.
 * @see modules/experiment/specs/experiment-batch-records.feature
 */
import type { TrpcAccess, TrpcProcedureFactory } from "@langwatch/api/trpc";
import type { AuthzPermission } from "@langwatch/authorization";
import { type BuiltinRoleKey, builtinRoleGrants } from "@langwatch/authz-contract";
import { batchRecordTrpc, experimentsTrpc } from "@langwatch/experiment-contract";
import { describe, expect, it } from "vitest";

import { batchRecordTrpcTransport } from "../batch-record.trpc.ts";
import { experimentDspyStepsRest } from "../experiment-dspy-steps.rest.ts";
import { experimentInitRest } from "../experiment-init.rest.ts";
import { experimentV3Rest } from "../experiment-v3.rest.ts";
import { experimentWorkbenchRunRest } from "../experiment-workbench-run.rest.ts";
import { experimentRest } from "../experiment.rest.ts";
import { experimentTrpcTransport } from "../experiment.trpc.ts";

/** Records the access each declared procedure asked for, building nothing. */
function accessDeclaredBy(declaration: {
  router(runtime: TrpcProcedureFactory<object>, app: (ctx: object) => never): unknown;
}): (AuthzPermission | TrpcAccess)[] {
  const declared: (AuthzPermission | TrpcAccess)[] = [];
  const runtime: TrpcProcedureFactory<object> = {
    procedure: ({ access }) => {
      declared.push(access.kind === "permission" ? access.permission : access);

      return {};
    },
    router: (record) => record,
  };

  declaration.router(runtime, () => {
    throw new Error("This test mounts but never handles a request");
  });

  return declared;
}

/** Name, kind and permission, as `origin/main`'s `experimentsRouter` had them. */
const MAIN_PROCEDURES = [
  ["saveExperiment", "mutation", "workflows:create"],
  ["saveEvaluationsV3", "mutation", "experiments:update"],
  ["getEvaluationsV3BySlug", "query", "experiments:view"],
  ["getWorkbenchVersion", "query", "experiments:view"],
  ["onExperimentUpdate", "subscription", "experiments:view"],
  ["listWorkbenchVersions", "query", "experiments:view"],
  ["commitWorkbenchVersion", "mutation", "experiments:update"],
  ["restoreWorkbenchVersion", "mutation", "experiments:update"],
  ["saveAsMonitor", "mutation", "workflows:create"],
  ["getExperimentBySlugOrId", "query", "experiments:view"],
  ["getExperimentWithDSLBySlug", "query", "experiments:view"],
  ["getAllByProjectId", "query", "experiments:view"],
  ["getAllForEvaluationsList", "query", "experiments:view"],
  ["getLastExperiment", "query", "experiments:view"],
  ["deleteExperiment", "mutation", "workflows:delete"],
  ["copy", "mutation", "evaluations:manage"],
  ["getExperimentDSPyRuns", "query", "experiments:view"],
  ["getExperimentDSPyStep", "query", "experiments:view"],
  ["getExperimentBatchEvaluationRuns", "query", "experiments:view"],
  ["getExperimentBatchEvaluationRun", "query", "experiments:view"],
] as const;

/** Added after the rewrite: people's thumbs and comments on stored outputs. */
const FEEDBACK_PROCEDURES = [
  ["listResultFeedback", "query", "experiments:view"],
  ["setResultFeedback", "mutation", "annotations:create"],
  ["removeResultFeedback", "mutation", "annotations:create"],
] as const;

const PROCEDURES = [...MAIN_PROCEDURES, ...FEEDBACK_PROCEDURES];

describe("given the experiments tRPC namespace", () => {
  describe("when the declaration is read", () => {
    it("declares the same twenty procedures, in the same kinds, as before the rewrite, then three", () => {
      expect(
        Object.entries(experimentsTrpc.members).map(([name, member]) => [name, member.kind]),
      ).toEqual(PROCEDURES.map(([name, kind]) => [name, kind]));
    });

    it("answers under the namespace the browser has always called", () => {
      expect(experimentsTrpc.namespace).toBe("experiments");
    });

    it("declares an output for every procedure", () => {
      const withoutOutput = Object.entries(experimentsTrpc.members)
        .filter(([, member]) => member.output === undefined)
        .map(([name]) => name);

      expect(withoutOutput).toEqual([]);
    });
  });

  describe("when the server half is mounted", () => {
    /** @scenario "Rating needs the annotation permission and reading needs the view permission" */
    it("binds every declared procedure once, on the permission it answered before", () => {
      expect(
        Object.keys(experimentsTrpc.members).map((name, index) => [
          name,
          accessDeclaredBy(experimentTrpcTransport)[index],
        ]),
      ).toEqual(PROCEDURES.map(([name, , permission]) => [name, permission]));
    });
  });
});

describe("given the built-in roles", () => {
  const permissionOf = (name: string): string => {
    const declared = accessDeclaredBy(experimentTrpcTransport);
    const index = Object.keys(experimentsTrpc.members).indexOf(name);
    return `${declared[index] as string}`;
  };
  const mayDo = (role: BuiltinRoleKey, name: string) =>
    builtinRoleGrants({ role, permission: permissionOf(name) });

  /** @scenario "Rating needs the annotation permission and reading needs the view permission" */
  it.each([
    ["admin", true, true],
    ["member", true, true],
    ["lite-member", true, true],
    ["viewer", false, true],
  ] as const)("lets %s rate: %s, and read: %s", (role, mayRate, mayRead) => {
    expect(mayDo(role, "setResultFeedback")).toBe(mayRate);
    expect(mayDo(role, "removeResultFeedback")).toBe(mayRate);
    expect(mayDo(role, "listResultFeedback")).toBe(mayRead);
  });
});

describe("given the batchRecord tRPC namespace experiment now serves", () => {
  describe("when the declaration and its server half are read", () => {
    /** @scenario "The batchRecord procedures keep their wire after the move" */
    it("keeps main's namespace, names, kinds and permissions", () => {
      const access = accessDeclaredBy(batchRecordTrpcTransport);

      expect(batchRecordTrpc.namespace).toBe("batchRecord");
      expect(
        Object.entries(batchRecordTrpc.members).map(([name, member], index) => [
          name,
          member.kind,
          access[index],
        ]),
      ).toEqual([
        ["getAllByexperimentIdGroup", "query", "workflows:view"],
        ["getAllByexperimentSlug", "query", "workflows:view"],
      ]);
    });
  });
});

describe("given the experiment REST families", () => {
  describe("when their declarations are read", () => {
    it("answers under the paths the SDKs and the published document already name", () => {
      expect([
        experimentRest.namespace,
        experimentInitRest.namespace,
        experimentDspyStepsRest.namespace,
      ]).toEqual(["experiments", "experiment", "dspy"]);
    });

    it("keeps the three experiment routes on their own permissions", () => {
      expect(
        experimentRest
          .router()
          .routes.map(({ method, path, operation, permission }) => [
            method,
            path,
            operation,
            permission,
          ]),
      ).toEqual([
        ["get", "/", "getApiExperiments", "experiments:view"],
        ["get", "/:slug", "getApiExperimentsBySlug", "experiments:view"],
        ["post", "/", "postApiExperiments", "experiments:create"],
      ]);
    });

    it("keeps the two SDK doors on the one literal path each has always answered at", () => {
      expect([
        ...experimentInitRest
          .router()
          .routes.map(({ method, path }) => `${method} /api/experiment${path}`),
        ...experimentDspyStepsRest
          .router()
          .routes.map(({ method, path }) => `${method} /api/dspy${path}`),
      ]).toEqual(["post /api/experiment/init", "post /api/dspy/log_steps"]);
    });

    /** @scenario "Each workbench endpoint declares the grain it needs" */
    it("keeps every project-keyed workbench route on the permission it answered before", () => {
      expect(
        experimentV3Rest
          .router()
          .routes.map(({ method, path, operation, permission }) => [
            method,
            path,
            operation,
            permission,
          ]),
      ).toEqual([
        ["post", "/:slug/run", "postApiExperimentsBySlugRun", "evaluations:create"],
        ["get", "/runs", "getApiExperimentsRuns", "evaluations:view"],
        ["get", "/runs/:runId", "getApiExperimentsRunsByRunId", "evaluations:view"],
        ["get", "/runs/:runId/results", "getApiExperimentsRunsByRunIdResults", "evaluations:view"],
        [
          "get",
          "/:experimentSlug/runs/:runId/feedback",
          "getApiExperimentsBySlugRunsByRunIdFeedback",
          "experiments:view",
        ],
        [
          "get",
          "/:slug/workbench-state",
          "getApiExperimentsBySlugWorkbenchState",
          "experiments:view",
        ],
        [
          "put",
          "/:slug/workbench-state",
          "putApiExperimentsBySlugWorkbenchState",
          "experiments:update",
        ],
        ["get", "/:slug/versions", "getApiExperimentsBySlugVersions", "experiments:view"],
        [
          "post",
          "/:slug/versions/:version/restore",
          "postApiExperimentsBySlugVersionsByVersionRestore",
          "experiments:update",
        ],
      ]);
    });

    it("keeps the two browser run doors at their paths, with project authorization", () => {
      const router = experimentWorkbenchRunRest.router();

      expect(router.credential).toBe("browser");
      expect(
        router.routes.map(({ method, path, operation, permission, access }) => [
          method,
          path,
          operation,
          permission,
          access?.kind,
        ]),
      ).toEqual([
        ["post", "/execute", "executeExperiment", "evaluations:manage", undefined],
        ["post", "/execute/follow", "followExperimentRun", "evaluations:manage", undefined],
        ["post", "/abort", "abortExperimentRun", "evaluations:manage", undefined],
      ]);
    });

    it("answers the browser run doors under the namespace they have always answered at", () => {
      expect(experimentWorkbenchRunRest.namespace).toBe(experimentV3Rest.namespace);
    });
  });
});

/**
 * One action, one permission: each evaluator, monitor, evaluate and trigger action asks the same
 * grain over REST as over tRPC, read from the installed declarations.
 * @vitest-environment node
 * @see specs/security/api-endpoint-authorization.feature
 */
import type { RestTransportDeclaration } from "@langwatch/api/rest";
import type { TrpcProcedureFactory, TrpcRouterDeclaration } from "@langwatch/api/trpc";
import { builtinRoleGrants } from "@langwatch/authz-contract";
import type { TrpcContract } from "@langwatch/module";
import { describe, expect, it } from "vitest";

import { processModules } from "../process-modules.generated.ts";

const declaresTrpcRouter = (transport: {
  readonly protocol: string;
}): transport is TrpcRouterDeclaration<unknown, TrpcContract> =>
  transport.protocol === "trpc" && "contract" in transport;

type AccessLike = { kind: string; permission?: string; permissions?: readonly string[] };

function permissionsOfAccess(access: AccessLike): string[] {
  if (access.kind === "permission" && access.permission) return [access.permission];
  if (access.kind === "permission-all" && access.permissions) return [...access.permissions];
  return [];
}

function routePermissions(route: {
  permission?: string;
  permissions?: readonly string[];
}): string[] {
  if (route.permissions) return [...route.permissions];
  if (route.permission) return [route.permission];
  return [];
}

/** `rest <namespace>.<operation>` and `trpc <namespace>.<procedure>` to what each one asks. */
function doors(): ReadonlyMap<string, string[]> {
  const asked = new Map<string, string[]>();
  for (const module of processModules) {
    for (const transport of module.transports ?? []) {
      if (declaresTrpcRouter(transport)) {
        const capture: TrpcProcedureFactory<object> = {
          procedure: ({ procedure, access }) =>
            asked.set(`trpc ${procedure}`, permissionsOfAccess(access as AccessLike)),
          router: (record) => record,
        };
        transport.router(capture, () => {
          throw new Error("no procedure runs while its declaration is read");
        });
      } else if (transport.protocol === "rest" && "router" in transport) {
        const declaration = (transport.router as () => RestTransportDeclaration<unknown>)();
        for (const route of declaration.routes) {
          asked.set(`rest ${declaration.namespace}.${route.operation}`, routePermissions(route));
        }
      }
    }
  }

  return asked;
}

function askedBy(names: readonly string[]): Record<string, string[] | undefined> {
  const installed = doors();

  return Object.fromEntries(names.map((name) => [name, installed.get(name)]));
}

const ALIGNED: Readonly<Record<string, { permission: string; doors: readonly string[] }>> = {
  "create an evaluator": {
    permission: "evaluations:create",
    doors: ["rest evaluators.postApiEvaluators", "trpc evaluators.create"],
  },
  "update an evaluator": {
    permission: "evaluations:update",
    doors: ["rest evaluators.putApiEvaluatorsById", "trpc evaluators.update"],
  },
  "delete an evaluator": {
    permission: "evaluations:delete",
    doors: ["rest evaluators.deleteApiEvaluatorsById", "trpc evaluators.delete"],
  },
  "delete a monitor": {
    permission: "evaluations:delete",
    doors: ["rest monitors.deleteApiMonitorsById", "trpc monitors.delete"],
  },
  "run an evaluator": {
    permission: "evaluations:create",
    doors: [
      "rest evaluations-legacy.postApiEvaluationsByEvaluatorEvaluate",
      "rest evaluations-legacy.postApiEvaluationsByEvaluatorBySubpathEvaluate",
      "rest evaluations-legacy.postApiGuardrailsByEvaluatorBySubpathEvaluate",
      "rest evaluations-legacy.postApiGuardrailsByEvaluatorEvaluate",
      "trpc evaluations.runEvaluation",
    ],
  },
  "create a trigger": {
    permission: "triggers:create",
    doors: [
      "rest triggers.postApiTriggers",
      "rest trigger-slack.postApiTriggerSlack",
      "trpc automation.create",
    ],
  },
  "delete a trigger": {
    permission: "triggers:delete",
    doors: ["rest triggers.deleteApiTriggersById", "trpc automation.deleteById"],
  },
};

function expectAligned(action: keyof typeof ALIGNED): void {
  const { permission, doors: names } = ALIGNED[action]!;

  expect(askedBy(names)).toEqual(Object.fromEntries(names.map((name) => [name, [permission]])));
}

describe("an evaluation action asked through REST and tRPC", () => {
  /** @scenario "Creating an evaluator asks evaluations:create on both doors" */
  it("asks evaluations:create to create an evaluator", () => {
    expectAligned("create an evaluator");
  });

  /** @scenario "Updating an evaluator asks evaluations:update on both doors" */
  it("asks evaluations:update to update an evaluator", () => {
    expectAligned("update an evaluator");
  });

  /** @scenario "Deleting an evaluator asks evaluations:delete on both doors" */
  it("asks evaluations:delete to delete an evaluator", () => {
    expectAligned("delete an evaluator");
  });

  /** @scenario "Deleting a monitor asks evaluations:delete on both doors" */
  it("asks evaluations:delete to delete a monitor", () => {
    expectAligned("delete a monitor");
  });

  /** @scenario "Running an evaluator asks evaluations:create on every door" */
  it("asks evaluations:create to run an evaluator", () => {
    expectAligned("run an evaluator");
  });

  /** @scenario "Creating a trigger asks triggers:create on every door" */
  it("asks triggers:create to create a trigger", () => {
    expectAligned("create a trigger");
  });

  /** @scenario "Deleting a trigger asks triggers:delete on both doors" */
  it("asks triggers:delete to delete a trigger", () => {
    expectAligned("delete a trigger");
  });

  /** @scenario "No built-in role loses an aligned action" */
  it("admits the member and admin roles to every aligned door and the viewer to none", () => {
    const asked = [...new Set(Object.values(ALIGNED).map(({ permission }) => permission))];
    const verdicts = (role: "member" | "admin" | "viewer") =>
      asked.filter((permission) => builtinRoleGrants({ role, permission }));

    expect(verdicts("member")).toEqual(asked);
    expect(verdicts("admin")).toEqual(asked);
    expect(verdicts("viewer")).toEqual([]);
  });
});

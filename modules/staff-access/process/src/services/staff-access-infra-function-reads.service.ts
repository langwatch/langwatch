import type {
  STAFF_ACCESS_INFRA_FUNCTIONS,
  StaffAccessFunctionInput,
  StaffAccessFunctionOutput,
} from "@langwatch/staff-access-contract";

import type { StaffAccessInfraChannel } from "../channels/staff-access-infra.channel.ts";
import {
  pageInputOf,
  pageOf,
  type StaffAccessFunctionRuns,
} from "../rules/staff-access-function.rules.ts";
import { lambdaRowOf, workloadEntriesOf } from "../rules/staff-access-infra-function.rules.ts";

type InfraReadsDeps = Readonly<{ infra: StaffAccessInfraChannel }>;

/** The infra ops function's read: the cluster and Lambda, each through the infra channel. */
export class StaffAccessInfraFunctionReadsService {
  readonly reads: StaffAccessFunctionRuns<keyof typeof STAFF_ACCESS_INFRA_FUNCTIONS>;

  private constructor(private readonly deps: InfraReadsDeps) {
    this.reads = { "infra.deployments": (call) => this.deployments(call) };
  }

  static create(deps: InfraReadsDeps): StaffAccessInfraFunctionReadsService {
    return new StaffAccessInfraFunctionReadsService(deps);
  }

  private async deployments({
    input,
  }: {
    input: StaffAccessFunctionInput<"infra.deployments">;
  }): Promise<StaffAccessFunctionOutput<"infra.deployments">> {
    const [cluster, lambda] = await Promise.all([
      this.deps.infra.readCluster(),
      this.deps.infra.readLambdaFunctions(),
    ]);
    const entries = cluster.state === "ok" ? cluster.namespaces.flatMap(workloadEntriesOf) : [];
    const functions = "functions" in lambda ? lambda.functions.map(lambdaRowOf) : [];
    const workloads = pageOf({
      rows: entries,
      keyOf: (entry) => entry.key,
      name: "infra.deployments",
      ...pageInputOf(input),
    });
    return {
      cluster: cluster.state,
      workloads: { ...workloads, items: workloads.items.map((entry) => entry.row) },
      lambda: lambda.state,
      // The allowlist is config and capped, so every function fits one page: no cursor to follow.
      lambdaFunctions: {
        items: functions,
        total: functions.length,
        truncated: false,
        nextCursor: null,
      },
    };
  }
}

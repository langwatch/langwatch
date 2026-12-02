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
import {
  lambdaRowOf,
  workloadKeyOf,
  workloadRowsOf,
} from "../rules/staff-access-infra-function.rules.ts";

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
    const workloads = cluster.state === "ok" ? cluster.namespaces.flatMap(workloadRowsOf) : [];
    const functions = lambda.state === "ok" ? lambda.functions.map(lambdaRowOf) : [];
    return {
      cluster: cluster.state,
      workloads: pageOf({
        rows: workloads,
        keyOf: workloadKeyOf,
        name: "infra.deployments",
        ...pageInputOf(input),
      }),
      lambda: lambda.state,
      lambdaFunctions: pageOf({
        rows: functions,
        keyOf: (row) => row.functionName,
        name: "infra.deployments.lambda",
      }),
    };
  }
}

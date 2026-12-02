import type {
  KubernetesClusterRead,
  LambdaFunctionsRead,
  StaffAccessInfraChannel,
} from "../staff-access-infra.channel.ts";

/** Answers the scripted cluster and Lambda reads; unscripted, both read as not configured. */
export class MemoryStaffAccessInfraChannel implements StaffAccessInfraChannel {
  cluster: KubernetesClusterRead = { state: "not_configured" };
  lambda: LambdaFunctionsRead = { state: "not_configured" };

  private constructor() {}

  static create(): MemoryStaffAccessInfraChannel {
    return new MemoryStaffAccessInfraChannel();
  }

  async readCluster(): Promise<KubernetesClusterRead> {
    return this.cluster;
  }

  async readLambdaFunctions(): Promise<LambdaFunctionsRead> {
    return this.lambda;
  }
}

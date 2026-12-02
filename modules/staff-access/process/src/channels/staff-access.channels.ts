import type { StaffAccessInfraChannel } from "./staff-access-infra.channel.ts";

/** Every channel staff access holds, as the container hands them to the module class. */
export interface StaffAccessChannels {
  /** The cluster and Lambda reads behind `infra.deployments`. */
  readonly infra: StaffAccessInfraChannel;
}

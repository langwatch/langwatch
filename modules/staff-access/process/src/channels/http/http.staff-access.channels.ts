import type { StaffAccessServerConfig } from "@langwatch/staff-access-contract";

import type { StaffAccessChannels } from "../staff-access.channels.ts";
import { HttpStaffAccessInfraChannel } from "./http.staff-access-infra.channel.ts";

/** The infra reads reach the Kubernetes API and Lambda with the pod's own identity. */
export class HttpStaffAccessChannels {
  static readonly requires = [] as const;

  static create({ config }: { config: StaffAccessServerConfig }): StaffAccessChannels {
    return { infra: HttpStaffAccessInfraChannel.create({ config }) };
  }
}

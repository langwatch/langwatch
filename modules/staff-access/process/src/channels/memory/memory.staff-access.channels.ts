import type { StaffAccessChannels } from "../staff-access.channels.ts";
import { MemoryStaffAccessInfraChannel } from "./memory.staff-access-infra.channel.ts";

/** Nothing leaves the process: the infra reads answer what a test scripted. */
export class MemoryStaffAccessChannels {
  static readonly requires = [] as const;

  static create(): StaffAccessChannels {
    return { infra: MemoryStaffAccessInfraChannel.create() };
  }
}

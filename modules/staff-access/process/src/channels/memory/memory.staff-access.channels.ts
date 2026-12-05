import type { StaffAccessChannels } from "../staff-access.channels.ts";

/** A memory install has no Prometheus and no trace store, so their functions answer that. */
export class MemoryStaffAccessChannels {
  static readonly requires = [] as const;

  static create(): StaffAccessChannels {
    return { prometheus: { configured: false }, tempo: { configured: false } };
  }
}

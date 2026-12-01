import type { StaffAccessChannels } from "../staff-access.channels.ts";

/** A memory install has no trace store, so the trace functions answer that they have none. */
export class MemoryStaffAccessChannels {
  static readonly requires = [] as const;

  static create(): StaffAccessChannels {
    return { tempo: { configured: false } };
  }
}

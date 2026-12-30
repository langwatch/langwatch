import type { StaffAccessChannels } from "../staff-access.channels.ts";

/** A memory install has no observability store, so the functions over one answer that. */
export class MemoryStaffAccessChannels {
  static readonly requires = [] as const;

  static create(): StaffAccessChannels {
    return {
      prometheus: { configured: false },
      tempo: { configured: false },
      logs: { configured: false },
    };
  }
}

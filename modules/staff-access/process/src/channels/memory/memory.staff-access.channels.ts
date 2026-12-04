import type { StaffAccessChannels } from "../staff-access.channels.ts";

/** A memory install has no Prometheus, so platform.metric_rate answers not configured. */
export class MemoryStaffAccessChannels {
  static readonly requires = [] as const;

  static create(): StaffAccessChannels {
    return { prometheus: { configured: false } };
  }
}

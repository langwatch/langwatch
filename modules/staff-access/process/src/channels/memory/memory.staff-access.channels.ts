import type { StaffAccessChannels } from "../staff-access.channels.ts";

/** A memory install has no Grafana or Prometheus, so their functions answer not configured. */
export class MemoryStaffAccessChannels {
  static readonly requires = [] as const;

  static create(): StaffAccessChannels {
    return { grafana: { configured: false }, prometheus: { configured: false } };
  }
}

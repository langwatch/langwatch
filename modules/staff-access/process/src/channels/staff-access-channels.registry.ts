import { defineChannels } from "@langwatch/process";

import { HttpStaffAccessChannels } from "./http/http.staff-access.channels.ts";
import { MemoryStaffAccessChannels } from "./memory/memory.staff-access.channels.ts";

export const staffAccessChannels = defineChannels({
  live: HttpStaffAccessChannels,
  memory: MemoryStaffAccessChannels,
});

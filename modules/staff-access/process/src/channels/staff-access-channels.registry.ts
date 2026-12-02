import { defineChannels } from "@langwatch/process";

import { HttpStaffAccessChannels } from "./http/http.staff-access.channels.ts";
import { MemoryStaffAccessChannels } from "./memory/memory.staff-access.channels.ts";

/** The container builds the tier the stores state and hands it to the module class (§5). */
export const staffAccessChannels = defineChannels({
  live: HttpStaffAccessChannels,
  memory: MemoryStaffAccessChannels,
});

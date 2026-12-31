import { defineRepositories } from "@langwatch/process";

import { LiveMonitorRepositories } from "./live/live.monitor.repositories.ts";
import { MemoryMonitorRepositories } from "./memory/memory.monitor.repositories.ts";

export const monitorRepositories = defineRepositories({
  live: LiveMonitorRepositories,
  memory: MemoryMonitorRepositories,
});

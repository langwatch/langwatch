import { defineRepositories } from "@langwatch/process";

import { LiveDataPrivacyRepositories } from "./live/live.data-privacy.repositories.ts";
import { MemoryDataPrivacyRepositories } from "./memory/memory.data-privacy.repositories.ts";

export const dataPrivacyRepositories = defineRepositories({
  live: LiveDataPrivacyRepositories,
  memory: MemoryDataPrivacyRepositories,
});

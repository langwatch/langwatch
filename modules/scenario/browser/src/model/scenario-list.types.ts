import type { Instant } from "@langwatch/time";

export type ScenarioListItem = {
  id: string;
  name: string;
  labels: string[];
  updatedAt: Instant;
  /** The models it uses in place of the project's own. */
  models?: string[];
};

export type ScenarioArchiveItem = {
  id: string;
  name: string;
};

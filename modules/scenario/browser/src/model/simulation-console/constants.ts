import type { Tokens } from "@langwatch/design-system/primitives";
import { SimulationRunStatus as ScenarioRunStatus } from "@langwatch/scenario-contract";

export const CONSOLE_COLORS: Record<string, Tokens["colors"]> = {
  consoleBg: "terminal.bg",
  consoleText: "terminal.fg",
  headerColor: "terminal.faint",
  successColor: "terminal.green",
  failureColor: "terminal.red",
  warningColor: "terminal.yellow",
  pendingColor: "terminal.yellow",
};

export const STATUS_DISPLAY_TEXT_MAP: Record<ScenarioRunStatus, string> = {
  [ScenarioRunStatus.SUCCESS]: "SUCCESS",
  [ScenarioRunStatus.ERROR]: "ERROR",
  [ScenarioRunStatus.CANCELLED]: "CANCELLED",
  [ScenarioRunStatus.IN_PROGRESS]: "IN PROGRESS",
  [ScenarioRunStatus.PENDING]: "PENDING",
  [ScenarioRunStatus.FAILED]: "FAILED",
  [ScenarioRunStatus.STALLED]: "STALLED",
  [ScenarioRunStatus.QUEUED]: "QUEUED",
  [ScenarioRunStatus.RUNNING]: "RUNNING",
  [ScenarioRunStatus.PENDING_EVALUATION]: "EVALUATING",
};

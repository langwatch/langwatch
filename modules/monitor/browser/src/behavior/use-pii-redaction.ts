import {
  type EvaluatorUnavailability,
  evaluatorUnavailabilitySchema,
} from "@langwatch/evaluation-contract";
/**
 * What the PII body reads besides the draft: whether the PII model runs for this project (from the
 * evaluator catalogue, as the evaluator drawer reads it) and the project's PII redaction level from
 * Data privacy, with the action that turns redaction on (modules/data-privacy/adrs/002).
 */
import { PII_DETECTION_EVALUATOR } from "@langwatch/evaluator-contract";
import type { PiiRedactionLevel } from "@langwatch/monitor-contract/draft";

import { useMonitorHost } from "../model/monitor-host.ts";
import { monitorApi } from "./monitor-api.ts";
import { usePiiCheckTerms } from "./use-pii-check-terms.ts";

/** Where the Data privacy settings live, where the Turn on redaction action lands. */
export const DATA_PRIVACY_SETTINGS_PATH = "/settings/data-privacy";

export type PiiModelAccess =
  | Readonly<{ status: "loading" }>
  | Readonly<{ status: "error"; retry: () => void }>
  /** Without `unavailable` the model runs for this project, once its price is accepted. */
  | Readonly<{ status: "ready"; unavailable: EvaluatorUnavailability | undefined }>;

/** Whether the PII model runs for this project, or that it is not known. */
export function usePiiModelAccess({
  projectId,
  enabled,
}: {
  projectId: string;
  enabled: boolean;
}): PiiModelAccess {
  const catalogue = monitorApi.evaluations.availableEvaluators.useQuery({ projectId }, { enabled });
  const read = evaluatorUnavailabilitySchema.safeParse(
    catalogue.data?.[PII_DETECTION_EVALUATOR]?.unavailable,
  );
  // A price still to accept keeps the model from running and not from being chosen: Save asks it.
  const isUnavailable = read.success && read.data.link?.href !== DATA_PRIVACY_SETTINGS_PATH;
  const terms = usePiiCheckTerms({ projectId, enabled: enabled && isUnavailable });
  if (!catalogue.data) {
    if (!catalogue.isError) return { status: "loading" };
    return { status: "error", retry: () => void catalogue.refetch() };
  }
  if (!isUnavailable) return { status: "ready", unavailable: undefined };
  if (terms.status === "loading") return { status: "loading" };
  // So does the monthly maximum: checks start again by themselves, and stay editable until then.
  const isPaused = terms.status === "ready" && terms.terms.pausedUntil !== null;
  return { status: "ready", unavailable: isPaused ? undefined : read.data };
}

/** Why the PII model cannot run for this project; undefined while unknown or when it can. */
export function usePiiModelUnavailability(
  scope: Parameters<typeof usePiiModelAccess>[0],
): EvaluatorUnavailability | undefined {
  const access = usePiiModelAccess(scope);
  return access.status === "ready" ? access.unavailable : undefined;
}

export type PiiRedaction =
  | Readonly<{ status: "loading" }>
  /** The level could not be read; the body shows no note. */
  | Readonly<{ status: "unknown" }>
  | Readonly<{
      status: "ready";
      level: PiiRedactionLevel;
      /** Whether this member may write the project's rule, which Turn on redaction asks. */
      canManage: boolean;
      isTurningOn: boolean;
      /** Writes Essential, then lands in Data privacy; a refusal shows a notice and stays. */
      turnOn: () => void;
    }>;

export function usePiiRedaction({
  projectId,
  enabled,
}: {
  projectId: string;
  enabled: boolean;
}): PiiRedaction {
  const host = useMonitorHost();
  const utils = monitorApi.useUtils();
  const read = monitorApi.dataPrivacy.getPiiRedactionLevel.useQuery({ projectId }, { enabled });
  const turnOn = monitorApi.dataPrivacy.turnOnPiiRedaction.useMutation();
  if (read.isError && !read.data) return { status: "unknown" };
  if (!read.data) return { status: "loading" };
  return {
    status: "ready",
    level: read.data.level,
    canManage: host.hasPermission("project:manage"),
    isTurningOn: turnOn.isPending,
    turnOn: () =>
      turnOn.mutate(
        { projectId },
        {
          onSuccess: () => {
            void utils.dataPrivacy.getPiiRedactionLevel.invalidate({ projectId });
            void utils.dataPrivacy.getSnapshot.invalidate();
            void utils.dataPrivacy.getOrganizationSnapshot.invalidate();
            host.navigate(DATA_PRIVACY_SETTINGS_PATH);
          },
          onError: (error) =>
            host.failed({ error, fallbackTitle: "Couldn't turn on PII redaction" }),
        },
      ),
  };
}

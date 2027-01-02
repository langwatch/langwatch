/**
 * Which of LangWatch's own models an LLM judge may pick, where the hosted models are released:
 * LangWatch Evals (preview) where the judge router answers for this organization, and LangWatch
 * Judge (preview) where the organization has it.
 */
import { useMonitorHost } from "../model/monitor-host.ts";
import { monitorApi } from "./monitor-api.ts";

export function useEvalsJudgeModel({
  projectId,
  enabled,
}: {
  projectId: string;
  enabled: boolean;
}): {
  /** LangWatch Evals (preview). */
  isOffered: boolean;
  /** LangWatch Judge (preview). */
  isLangWatchJudgeOffered: boolean;
  /** Whether it is still unknown which of the two is offered. */
  isLoading: boolean;
} {
  const host = useMonitorHost();
  const isRouted = host.isJudgeRouted();
  const isJudgeOn = host.isLangWatchJudgeOn();
  // The hosted models' release is read with `analytics:view`; without it none is offered.
  const isAnyOn = isRouted !== false || isJudgeOn !== false;
  const canRead = enabled && isAnyOn && host.hasPermission("analytics:view");
  const access = monitorApi.instantEval.access.useQuery({ projectId }, { enabled: canRead });
  if (!canRead) return { isOffered: false, isLangWatchJudgeOffered: false, isLoading: false };
  const isReleased = access.data?.hostedReleased === true;
  const isReading = !access.data && !access.isError;
  return {
    isOffered: isRouted === true && isReleased,
    isLangWatchJudgeOffered: isJudgeOn === true && isReleased,
    isLoading: isRouted === undefined || isJudgeOn === undefined || isReading,
  };
}

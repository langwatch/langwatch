import { isForbiddenAnswer } from "@langwatch/browser-host/session-version";
import { useOrganizationTeamProject } from "@langwatch/browser-host/use-organization-team-project";
import { useCallback, useEffect, useRef } from "react";
import { useShallow } from "zustand/react/shallow";

import { experimentApi } from "../experiment-api.ts";
import { useEvaluationsV3Store } from "./use-evaluations-v3-store.ts";

const WARMUP_INTERVAL_MS = 30_000; // Send warmup every 30 seconds

type WarmupClient = ReturnType<typeof experimentApi.useUtils>["client"];

/** One warmup: a refusal (the runner gate, ADR-223) calls `refused`; any other shows nothing. */
function warm({
  client,
  input,
  refused,
}: {
  client: WarmupClient;
  input: { projectId: string; count: number };
  refused: () => void;
}): void {
  client.evaluations.warmupLambda.mutate(input).catch((error: unknown) => {
    if (isForbiddenAnswer(error)) refused();
  });
}

/**
 * Hook that silently warms up AWS Lambda instances used by langwatch_nlp. A failure shows nothing;
 * a refusal (the runner gate, ADR-223) stops warming until the page is opened again.
 */
export const useLambdaWarmup = () => {
  const { project } = useOrganizationTeamProject();
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const isPageVisibleRef = useRef(true);
  const refusedRef = useRef(false);

  const concurrency = useEvaluationsV3Store(useShallow((state) => state.ui.concurrency ?? 10));

  // Calculate number of warmup requests: half of concurrency, min 1
  const warmupCount = Math.max(1, Math.floor(concurrency / 2));

  // The imperative client, not a hook mutation: the mutation cache toasts every failure.
  const { client } = experimentApi.useUtils();
  const clientRef = useRef(client);
  clientRef.current = client;

  const stopWarmupInterval = useCallback(() => {
    if (intervalRef.current) {
      clearInterval(intervalRef.current);
    }
    intervalRef.current = null;
  }, []);

  const sendWarmup = useCallback(() => {
    if (!isPageVisibleRef.current || !project || refusedRef.current) return;

    warm({
      client: clientRef.current,
      input: { projectId: project.id, count: warmupCount },
      refused: () => {
        refusedRef.current = true;
        stopWarmupInterval();
      },
    });
  }, [project, warmupCount, stopWarmupInterval]);

  const restartWarmupInterval = useCallback(() => {
    stopWarmupInterval();
    if (!refusedRef.current) intervalRef.current = setInterval(sendWarmup, WARMUP_INTERVAL_MS);
  }, [sendWarmup, stopWarmupInterval]);

  // Set up interval for periodic warmup
  useEffect(() => {
    if (!project) return;

    // Send initial warmup request immediately
    sendWarmup();

    // Set up periodic warmup
    restartWarmupInterval();

    // Handle page visibility changes
    const handleVisibilityChange = () => {
      isPageVisibleRef.current = !document.hidden;
      if (document.hidden) {
        // Page hidden, stop sending warmup requests
        stopWarmupInterval();
        return;
      }

      // Page became visible, send warmup immediately and restart interval
      sendWarmup();
      restartWarmupInterval();
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      stopWarmupInterval();
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [project, restartWarmupInterval, sendWarmup, stopWarmupInterval]);

  return null; // This hook has no return value, it just runs side effects
};

import { useRouter } from "@langwatch/browser-host/use-router";
/**
 * Sends a saved simulations address to the Agent Testing address that shows the same thing.
 * @see specs/features/agent-testing/page-structure.feature
 */
import { useEffect } from "react";

import { toAgentTestingAddress } from "./use-suite-routing.ts";

export function useAgentTestingRedirect({
  segments,
}: {
  /** The address segments under `/simulations`. */
  segments: string[];
}): void {
  const router = useRouter();
  const projectSlug = router.query.project;
  const target =
    router.isReady && typeof projectSlug === "string"
      ? toAgentTestingAddress({
          projectSlug,
          segments,
          query: router.search,
        })
      : null;

  useEffect(() => {
    if (target) void router.replace(target);
  }, [target]); // eslint-disable-line react-hooks/exhaustive-deps
}

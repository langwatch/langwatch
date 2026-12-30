import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";

import { narrowedRestKey } from "./read-further-experiment-pages.ts";

/**
 * Clearing the filter stops the read before its next page and forgets what it held. The rest is
 * read again when the first page is read again (a hint), one page at a time.
 */
export function useNarrowedRestLifecycle({
  projectId,
  narrowed,
  readAt,
  canRead,
  reread,
}: {
  projectId: string;
  narrowed: boolean;
  readAt: number | undefined;
  canRead: boolean;
  reread: () => void;
}) {
  const queryClient = useQueryClient();
  useEffect(() => {
    if (narrowed) return;
    const queryKey = narrowedRestKey(projectId);
    void queryClient.cancelQueries({ queryKey }).then(() => {
      queryClient.removeQueries({ queryKey });
    });
  }, [narrowed, queryClient, projectId]);

  const seen = useRef(readAt);
  useEffect(() => {
    const earlier = seen.current;
    seen.current = readAt;
    if (earlier === undefined || earlier === readAt || !canRead) return;
    reread();
  }, [readAt, canRead, reread]);
}

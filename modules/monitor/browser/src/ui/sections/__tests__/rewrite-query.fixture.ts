/** monitors.rewriteQuery as TanStack Query runs it, over an answer the test sets or holds back. */
import type { MonitorQueryRewrite } from "@langwatch/monitor-contract";
import { act } from "@testing-library/react";
import { useEffect, useRef, useState } from "react";

export type RewriteStore = {
  writes: { procedure: string; input: Record<string, unknown> }[];
  /** What Langy answers; held back while `held` is a list, until a test releases it. */
  answer: unknown;
  held: (() => void)[] | undefined;
};

type Answer = MonitorQueryRewrite | { error: unknown };

/** No answer reaches an unmounted caller, or one that was reset since it asked. */
export function useRewriteDouble(store: RewriteStore) {
  const [state, setState] = useState<{ data?: unknown; error?: unknown; isPending: boolean }>({
    isPending: false,
  });
  const awaited = useRef(0);
  useEffect(() => {
    awaited.current = 0;
    return () => {
      awaited.current = -1;
    };
  }, []);
  return {
    ...state,
    isError: state.error !== undefined,
    reset: () => {
      awaited.current += 1;
      setState({ isPending: false });
    },
    mutate: (input: Record<string, unknown>, options: { onSuccess: (answer: unknown) => void }) => {
      store.writes.push({ procedure: "monitors.rewriteQuery", input });
      awaited.current += 1;
      const asked = awaited.current;
      const release = () => {
        if (awaited.current !== asked) return;
        const answer = store.answer as Answer;
        if ("error" in answer) {
          setState({ isPending: false, error: answer.error });
          return;
        }
        setState({ isPending: false, data: answer });
        options.onSuccess(answer);
      };
      if (!store.held) return release();
      setState({ isPending: true });
      store.held.push(release);
    },
  };
}

/** Lets Langy's held answers land. */
export async function releaseAnswers(store: RewriteStore) {
  await act(async () => {
    for (const answer of store.held ?? []) answer();
  });
}

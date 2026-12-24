import { useEffect, useRef } from "react";

/**
 * Wraps an async step so it answers false once the drawer it began in has closed, even if the
 * drawer opened again meanwhile: what the step was for belongs to a session that ended.
 */
export function useOpenSessionGuard(
  open: boolean,
): <Args extends unknown[]>(
  step: (...args: Args) => Promise<boolean>,
) => (...args: Args) => Promise<boolean> {
  const session = useRef(0);
  useEffect(() => {
    session.current += 1;
  }, [open]);
  return (step) =>
    async (...args) => {
      const started = session.current;
      const answer = await step(...args);
      return answer && session.current === started;
    };
}

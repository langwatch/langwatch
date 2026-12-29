/**
 * A value that follows its source until `freeze` is called, then stays as it was at that moment.
 * Used so a flag that answers after a line has typed never adds or removes an entry.
 * @see specs/features/onboarding/guided-welcome-takeover.feature
 */
import { useCallback, useEffect, useRef, useState } from "react";

export function useFrozenOnceTyped<T>({ value }: { value: T }): { current: T; freeze: () => void } {
  const latest = useRef(value);
  const [frozen, setFrozen] = useState<{ value: T } | null>(null);
  useEffect(() => {
    latest.current = value;
  }, [value]);
  const freeze = useCallback(
    () => setFrozen((already) => already ?? { value: latest.current }),
    [],
  );
  return { current: frozen ? frozen.value : value, freeze };
}

import { useEffect, useState } from "react";

/** A copy of `value` that only follows it after `delayMs` with no change. */
export function useDebouncedValue<T>({ value, delayMs }: { value: T; delayMs: number }): T {
  const [debounced, setDebounced] = useState(value);

  useEffect(() => {
    const id = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(id);
  }, [value, delayMs]);

  return debounced;
}

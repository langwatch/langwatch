import { useEffect, useRef } from "react";

/**
 * The value the rows were last ordered from while a run goes with a view on, so shown rows
 * hold still; live otherwise. A view turned on mid-run holds the value at that moment.
 */
export const useHeldWhile = <T>({ value, freezes }: { value: T; freezes: boolean }): T => {
  // A run clears the cells it reruns in the same update that marks it running.
  // The snapshot is taken after commit, so it is the last value shown before holding.
  const lastLive = useRef(value);
  useEffect(() => {
    if (!freezes) lastLive.current = value;
  }, [value, freezes]);
  return freezes ? lastLive.current : value;
};

import { act } from "@testing-library/react";
import { useSyncExternalStore } from "react";

let reads = 0;
const readers = new Set<() => void>();

function subscribe(reader: () => void): () => void {
  readers.add(reader);
  return () => void readers.delete(reader);
}

/** Called in a mocked read, so that `reread` renders whoever reads it again. */
export function useReread(): void {
  useSyncExternalStore(subscribe, () => reads);
}

/** Answers the mocked reads again, as a refetch that brought something else does. */
export function reread(): void {
  act(() => {
    reads += 1;
    for (const reader of readers) reader();
  });
}

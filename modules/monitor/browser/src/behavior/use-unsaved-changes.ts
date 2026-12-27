/**
 * Whether the member changed what Save would write. What the form fills in by itself before the
 * first change is where they start from, and a part a save already stored starts from there, even
 * when the rest of that save failed.
 */
import { useState } from "react";

import type { WrittenForm } from "./use-online-evaluation-form.ts";

const PARTS = ["evaluation", "judge"] as const;

export function useUnsavedChanges({
  written,
  persisted,
  hasMore,
  isDraftEdited = false,
}: {
  written: WrittenForm;
  persisted: Partial<WrittenForm>;
  /** Whether something else is left to write, such as a follow-up or a label. */
  hasMore: boolean;
  /** Whether the draft holds an edit, made with a press here or by code outside the page. */
  isDraftEdited?: boolean;
}) {
  const [start, setStart] = useState(written);
  const [hasActed, setHasActed] = useState(false);
  const canDiffer = hasActed || isDraftEdited;
  if (!canDiffer && PARTS.some((part) => start[part] !== written[part])) setStart(written);
  const act = () => setHasActed(true);
  const isFormChanged = PARTS.some((part) => (persisted[part] ?? start[part]) !== written[part]);
  return {
    isChanged: (canDiffer && isFormChanged) || hasMore,
    /** Spread on the editor: any press, key or typed value inside it counts as acting. */
    watch: {
      onPointerDownCapture: act,
      onClickCapture: act,
      onKeyDownCapture: act,
      onChangeCapture: act,
    },
  };
}

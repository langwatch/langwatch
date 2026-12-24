/**
 * Whether the member changed what Save would write. What the form fills in by itself before the
 * first press or key, such as a judge's default model, is where they start from.
 */
import { useState } from "react";

export function useUnsavedChanges({
  written,
  isFollowUpChanged,
}: {
  /** What Save would write, as text. */
  written: string;
  isFollowUpChanged: boolean;
}) {
  const [start, setStart] = useState(written);
  const [hasActed, setHasActed] = useState(false);
  if (!hasActed && start !== written) setStart(written);
  const act = () => setHasActed(true);
  return {
    isChanged: (hasActed && start !== written) || isFollowUpChanged,
    /** Spread on the editor: any press, key or typed value inside it counts as acting. */
    watch: {
      onPointerDownCapture: act,
      onClickCapture: act,
      onKeyDownCapture: act,
      onChangeCapture: act,
    },
  };
}

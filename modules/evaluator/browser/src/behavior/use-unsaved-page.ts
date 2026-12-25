/**
 * Whether leaving an evaluator page loses changes. A save that opens another page says so first,
 * because the form still holds what was just saved when the page is left.
 * @see modules/evaluator/specs/evaluator-pages.feature
 */
import { useRef } from "react";

export function useUnsavedPage() {
  const isLeavingSaved = useRef(false);
  return {
    leaveSaved: () => {
      isLeavingSaved.current = true;
    },
    /** Read when the page is about to be left. */
    asksWhen: (isChanged: boolean) => () => isChanged && !isLeavingSaved.current,
  };
}

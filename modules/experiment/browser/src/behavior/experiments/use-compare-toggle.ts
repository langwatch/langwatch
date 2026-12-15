import { useEffect, useRef, useState } from "react";

/**
 * Whether the comparison is open. Closing it puts focus back on the button that opened it, so a
 * keyboard user is not dropped at the top of the page.
 */
export function useCompareToggle() {
  const [comparing, setComparing] = useState(false);
  const compareButton = useRef<HTMLButtonElement>(null);
  const opened = useRef(false);
  useEffect(() => {
    if (comparing) opened.current = true;
    else if (opened.current) compareButton.current?.focus();
  }, [comparing]);
  return {
    comparing,
    compareButton,
    open: () => setComparing(true),
    close: () => setComparing(false),
  };
}

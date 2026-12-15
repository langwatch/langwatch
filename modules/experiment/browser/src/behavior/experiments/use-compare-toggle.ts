import { useEffect, useRef, useState } from "react";

/**
 * Whether the comparison is open, for one project: a switch to another project closes it. Closing
 * puts focus back on the button that opened it, so a keyboard user is not dropped at the top.
 */
export function useCompareToggle({ projectId }: { projectId: string }) {
  const [openIn, setOpenIn] = useState<string | undefined>(undefined);
  const [seen, setSeen] = useState(projectId);
  // A new project ends the comparison for good: coming back does not reopen it.
  if (seen !== projectId) {
    setSeen(projectId);
    setOpenIn(undefined);
  }
  const comparing = openIn === projectId;
  const compareButton = useRef<HTMLButtonElement>(null);
  const opened = useRef(false);
  useEffect(() => {
    if (comparing) opened.current = true;
    else if (opened.current) compareButton.current?.focus();
  }, [comparing]);
  return {
    comparing,
    compareButton,
    open: () => setOpenIn(projectId),
    close: () => setOpenIn(undefined),
  };
}

/**
 * Asks before a page with unsaved changes is left: a link, the browser's back button, or a
 * reload, where the browser asks in its own words. A change of query alone, as a drawer makes,
 * is not leaving, unless it names one of the page's own steps.
 */
import { Dialog } from "@langwatch/design-system/dialog";
import { Text } from "@langwatch/design-system/primitives";
import { useContext, useEffect } from "react";
import { UNSAFE_DataRouterContext, useBlocker } from "react-router";

export type UnsavedChangesGuardProps = Readonly<{
  /** Read when the page is about to be left, so a save that just finished counts. */
  hasUnsavedChanges: () => boolean;
  /** The query parameters that name the page's steps: a change of one leaves the form. */
  stepParams?: readonly string[];
}>;

type Place = Readonly<{ pathname: string; search: string }>;

function isLeaving({
  from,
  to,
  stepParams,
}: {
  from: Place;
  to: Place;
  stepParams: readonly string[];
}): boolean {
  if (from.pathname !== to.pathname) return true;
  const [before, after] = [new URLSearchParams(from.search), new URLSearchParams(to.search)];
  return stepParams.some((name) => before.get(name) !== after.get(name));
}

export function UnsavedChangesGuard(props: UnsavedChangesGuardProps) {
  // The blocker needs the application's router; a screen drawn without one has nowhere to go.
  return useContext(UNSAFE_DataRouterContext) ? <RoutedGuard {...props} /> : null;
}

function RoutedGuard({ hasUnsavedChanges, stepParams = [] }: UnsavedChangesGuardProps) {
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      isLeaving({ from: currentLocation, to: nextLocation, stepParams }) && hasUnsavedChanges(),
  );

  useEffect(() => {
    const askBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!hasUnsavedChanges()) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", askBeforeUnload);
    return () => window.removeEventListener("beforeunload", askBeforeUnload);
  }, [hasUnsavedChanges]);

  const stay = () => blocker.reset?.();
  return (
    <Dialog
      open={blocker.state === "blocked"}
      onClose={stay}
      title="Discard unsaved changes?"
      primaryAction={{ label: "Discard", onClick: () => blocker.proceed?.(), danger: true }}
      secondaryAction={{ label: "Keep editing", onClick: stay }}
    >
      <Text color="fg.muted" textStyle="sm">
        Your changes aren't saved yet.
      </Text>
    </Dialog>
  );
}

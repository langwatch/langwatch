/**
 * Asks before a page with unsaved changes is left: a link, the browser's back button, or a
 * reload, where the browser asks in its own words. A change of query alone, as a drawer makes,
 * is not leaving.
 */
import { Dialog } from "@langwatch/design-system/dialog";
import { Text } from "@langwatch/design-system/primitives";
import { useContext, useEffect } from "react";
import { UNSAFE_DataRouterContext, useBlocker } from "react-router";

export type UnsavedChangesGuardProps = Readonly<{
  /** Read when the page is about to be left, so a save that just finished counts. */
  hasUnsavedChanges: () => boolean;
}>;

export function UnsavedChangesGuard(props: UnsavedChangesGuardProps) {
  // The blocker needs the application's router; a screen drawn without one has nowhere to go.
  return useContext(UNSAFE_DataRouterContext) ? <RoutedGuard {...props} /> : null;
}

function RoutedGuard({ hasUnsavedChanges }: UnsavedChangesGuardProps) {
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      currentLocation.pathname !== nextLocation.pathname && hasUnsavedChanges(),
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

import { readSlice } from "@langwatch/browser-host/global-store";
import {
  LANGY_ABSENT_REGISTRATIONS,
  LANGY_REGISTRATIONS_SLICE,
  type LangyRegistrationsState,
  type LangyUiActionHandlers,
} from "@langwatch/langy-contract";
import { useEffect } from "react";

const useLangyRegistrations = readSlice<LangyRegistrationsState>({
  name: LANGY_REGISTRATIONS_SLICE,
  absent: LANGY_ABSENT_REGISTRATIONS,
});

/**
 * The live actions a screen answers for Langy while it is mounted; nothing where Langy is not
 * installed. Pass the same object on every render: a new one registers again.
 * Spec: specs/langy/langy-ui-actions.feature
 */
export function useRegisterLangyActions(handlers: LangyUiActionHandlers): void {
  const registerActions = useLangyRegistrations((state) => state.registerActions);
  const clearActions = useLangyRegistrations((state) => state.clearActions);
  useEffect(() => {
    registerActions(handlers);
    return clearActions;
  }, [handlers, registerActions, clearActions]);
}

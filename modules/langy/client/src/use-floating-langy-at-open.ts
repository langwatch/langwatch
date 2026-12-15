import { readSlice } from "@langwatch/browser-host/global-store";
import {
  LANGY_ABSENT_SURFACE,
  LANGY_STORE_SLICE,
  type LangySliceSurface,
} from "@langwatch/langy-contract";
import { useState } from "react";

const useLangyStore = readSlice<LangySliceSurface>({
  name: LANGY_STORE_SLICE,
  absent: LANGY_ABSENT_SURFACE,
});

/**
 * Whether Langy was open in floating mode when the component first mounted, never updated.
 * The floating card has to hop out before a drawer slides in, so the drawer waits only
 * if Langy was floating at open. False where Langy is not installed.
 */
export function useFloatingLangyAtOpen(): boolean {
  const floatingLangyOpen = useLangyStore((s) => s.isOpen && s.panelMode === "floating");
  const [waitForFloatingLangy] = useState(() => floatingLangyOpen);
  return waitForFloatingLangy;
}

/**
 * What a browser installs when it installs account suspension: the Ops page that suspends an
 * account with a reason and a passkey, and lifts a suspension (ADR-209).
 */

import { defineBrowserModule } from "@langwatch/browser";

export const accountSuspensionWeb = defineBrowserModule("account-suspension").withScreens({
  "pages/ops/suspensions": {
    requires: "ops:manage",
    load: () => import("./ui/sections/suspensions.screen.tsx"),
  },
});

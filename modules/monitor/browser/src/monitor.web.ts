/**
 * What a browser installs when it installs monitor: the online-evaluations
 * screen a project runs over its live traces and threads.
 */

import { defineBrowserModule } from "@langwatch/browser";

export const monitorWeb = defineBrowserModule("monitor")
  .withHosts({
    requires: ["MonitorHostApi"],
    mounts: { MonitorHostApi: { load: () => import("./behavior/monitor-host-mount.tsx") } },
  })
  .withScreens({
    "pages/[project]/online-evaluations/[monitorId]": {
      path: "/:project/online-evaluations/:monitorId",
      within: "project",
      label: "Online evaluation",
      requires: "evaluations:view",
      load: () => import("./ui/sections/online-evaluation-details.screen.tsx"),
    },
    "pages/[project]/online-evaluations": {
      path: "/:project/online-evaluations",
      within: "project",
      label: "Online Evaluations",
      requires: "evaluations:view",
      load: () => import("./ui/sections/online-evaluations.screen.tsx"),
    },
  });

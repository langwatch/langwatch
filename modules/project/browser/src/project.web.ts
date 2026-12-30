/**
 * What a browser installs when it installs project: the home a member
 * lands on, and the project settings page.
 */

import { defineBrowserModule } from "@langwatch/browser";
import {
  HeroAskFieldToken,
  LegacyKeyRefusalNoticeToken,
  ProjectSwitcherToken,
} from "@langwatch/project-client";

export const projectWeb = defineBrowserModule("project")
  .withHosts({
    requires: ["ProjectHostApi", "ProjectHomeHost"],
    mounts: {
      ProjectHostApi: { load: () => import("./behavior/project-host-mount.tsx") },
      ProjectHomeHost: { load: () => import("./behavior/project-home-host-mount.tsx") },
    },
  })
  .withScreens({
    "pages/[project]/index": {
      path: "/:project",
      within: "project",
      label: "Home",
      load: () => import("./ui/sections/home/home-screen.tsx"),
    },
    // Placed by the application's settings table until a settings anchor
    // accepts declared routes; the loader is this module's either way.
    "pages/settings": {
      path: "/settings",
      within: "settings",
      label: "Organization settings",
      requires: "organization:view",
      load: () => import("./ui/sections/project-settings/project-settings-screen.tsx"),
    },
    "pages/settings/project": {
      path: "/settings/project",
      within: "settings",
      label: "Project settings",
      requires: "project:update",
      load: async () => ({
        default: (await import("./ui/sections/project-settings/project-settings-screen.tsx"))
          .ProjectGeneralScreen,
      }),
    },
  })
  /** The inline command palette, lent to governance's overview hero by token (§10.1). */
  .lends(HeroAskFieldToken, {
    load: async () => ({
      default: (await import("./ui/sections/home/components/langy-home-hero.tsx")).HeroAskField,
    }),
  })
  /** Main's project selector, lent to pages outside the navigation shell (§10). */
  .lends(ProjectSwitcherToken, { load: () => import("./ui/blocks/project-switcher.tsx") })
  /** The owner's notice that the old key was refused, lent to the API keys page (ADR-002). */
  .lends(LegacyKeyRefusalNoticeToken, {
    load: () => import("./ui/sections/legacy-key-refusal-notice.tsx"),
  });

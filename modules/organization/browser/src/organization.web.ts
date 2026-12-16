/**
 * What a browser installs when it installs organization: the Directory
 * (members, teams, groups) and Audit Log settings screens, and the two surfaces
 * annotation and project mount today.
 */

import { defineBrowserModule } from "@langwatch/browser";
import { planTrpc } from "@langwatch/entitlement-contract";
import {
  CreateProjectDrawerToken,
  CreateTeamDrawerToken,
  EditProjectDrawerToken,
  InviteMemberDrawerToken,
  HeldMembershipGateToken,
  JoinInsteadToken,
  JoinOfferToken,
  PendingJoinRequestsToken,
  PersonDrawerToken,
  ProjectDepartmentFieldToken,
  RequestAccessToken,
} from "@langwatch/organization-client";
import { organizationTrpc } from "@langwatch/organization-contract";

import { organizationApi } from "./behavior/organization-api.ts";

export const organizationWeb = defineBrowserModule("organization")
  // The api reads plan.getActivePlan too, so the plan's tier travels with it.
  .withApi(organizationApi, { contracts: [organizationTrpc, planTrpc] })
  .withHosts({
    requires: ["OrganizationHostApi"],
    mounts: {
      OrganizationHostApi: { load: () => import("./behavior/organization-host-mount.tsx") },
    },
  })
  .withScreens({
    // Placed by the application's settings table until a settings anchor
    // accepts declared routes; the loader is this module's either way.
    "pages/settings/audit-log": {
      path: "/settings/audit-log",
      within: "settings",
      label: "Audit Log",
      // The grant the menu entry and the read ask too, so all three agree (Alex, 2026-10-11).
      requires: "auditLog:view",
      load: () => import("./ui/sections/organization/audit-log.screen.tsx"),
    },
    // Members, Teams and Groups are the Directory's tabs; their old addresses redirect.
    "pages/settings/directory": {
      path: "/settings/directory",
      within: "settings",
      label: "Users",
      load: () => import("./ui/sections/organization/directory.screen.tsx"),
    },
    "pages/settings/authentication": {
      path: "/settings/authentication",
      within: "settings",
      label: "Authentication",
      requires: "sso:view",
      load: () =>
        import("./features/authentication-settings/ui/sections/authentication-settings.screen.tsx"),
    },
    // Where `/` lands a member on no team: a page of its own, outside the chrome.
    "pages/waiting-for-access": {
      load: () => import("./ui/sections/organization/waiting-for-team-access.screen.tsx"),
    },
    "pages/settings/teams/[team]": {
      path: "/settings/teams/:team",
      within: "settings",
      requires: "team:view",
      load: () => import("./ui/sections/organization/team-detail.screen.tsx"),
    },
  })
  /** Organization's drawers, opened by the tokens in organization-client (§10.1). */
  .drawer(CreateProjectDrawerToken, {
    load: async () => ({
      default: (await import("./ui/sections/create-project-drawer.tsx")).CreateProjectDrawer,
    }),
  })
  .drawer(EditProjectDrawerToken, {
    load: async () => ({
      default: (await import("./ui/sections/edit-project-drawer.tsx")).EditProjectDrawer,
    }),
  })
  .drawer(CreateTeamDrawerToken, {
    load: async () => ({
      default: (await import("./ui/sections/create-team-drawer.tsx")).CreateTeamDrawer,
    }),
  })
  .drawer(InviteMemberDrawerToken, {
    load: async () => ({
      default: (await import("./ui/sections/invite-member-drawer.tsx")).InviteMemberDrawer,
    }),
  })
  /** One member, from the members list: `?drawer.open=person&drawer.userId=…`. */
  .drawer(PersonDrawerToken, {
    load: async () => ({
      default: (await import("./ui/sections/person-drawer.tsx")).PersonDrawer,
    }),
  })
  /** What the composition root installs: scope, copy targets, facts and the waiting screen. */
  .withCapabilities({
    /** Where they are standing: the composition root awaits this before it renders. */
    scope: { load: () => import("./behavior/scope-capability.ts") },
    /** Where the reader could replicate a thing to, graded per project (§10.1). */
    copyTargets: { load: () => import("./behavior/copy-targets-capability.ts") },
    /** The organization graph the chrome draws its switchers from. */
    organizationFacts: { load: () => import("./behavior/ui-organization-facts.ts") },
    /** Shown in place of the dashboard body to a member on none of its teams. */
    teamAccessWaiting: { load: () => import("./ui/sections/team-access-waiting.tsx") },
  })
  /** The join offer onboarding's welcome and the shell's dashboard body draw. */
  .lends(JoinOfferToken, {
    load: () => import("./features/join-offer/ui/sections/join-your-team-takeover.tsx"),
  })
  /** The organization form's quiet way back to the team, once the offer was declined. */
  .lends(JoinInsteadToken, {
    load: () => import("./features/join-offer/ui/blocks/join-instead-action.tsx"),
  })
  /** Onboarding's welcome, held back for somebody whose only memberships give no access. */
  .lends(HeldMembershipGateToken, {
    load: () => import("./ui/sections/held-membership-gate.tsx"),
  })
  /** Request access, lent to the refusals a full seat would lift (seat-requests.feature). */
  .lends(RequestAccessToken, {
    load: () => import("./ui/sections/request-access.tsx"),
  })
  /** People waiting at the door, lent to project's home for those who can answer (§10.1). */
  .lends(PendingJoinRequestsToken, {
    load: async () => ({
      default: (await import("./ui/sections/pending-join-requests.tsx")).PendingJoinRequests,
    }),
  })
  /** A project's department row, lent to project's settings form (§10.1). */
  .lends(ProjectDepartmentFieldToken, {
    load: async () => ({
      default: (await import("./ui/sections/project-department-field.tsx")).ProjectDepartmentField,
    }),
  });

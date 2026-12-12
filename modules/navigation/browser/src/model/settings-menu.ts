/** Settings navigation as data; model not hook, gates belong to host; shell menu, not page menu */

import type { Hosting } from "@langwatch/browser-host/deployment";
import type { FeatureName } from "@langwatch/design-system/feature-mark";
import {
  Activity,
  Anvil,
  BotMessageSquare,
  Archive,
  BadgeCheck,
  Cloud,
  Blocks,
  Brain,
  Bug,
  Cable,
  Building2,
  Coins,
  CreditCard,
  EyeOff,
  Server,
  Fingerprint,
  Flag,
  FolderOpen,
  Gauge,
  KeyRound,
  LogIn,
  MailX,
  Network,
  RefreshCw,
  ScrollText,
  Settings2,
  ShieldBan,
  ShieldCheck,
  Sparkles,
  Stethoscope,
  UserCog,
  UserX,
  UserRound,
  Workflow,
  Vault,
  Waypoints,
  UserStar,
  UsersRound,
  ShieldUser,
  FolderSync,
  Receipt,
  Ticket,
  UserSearch,
  BookUser,
  Trash2,
  type LucideIcon,
} from "lucide-react";

import { isPathUnder } from "./products.ts";

export interface SettingsMenuItem {
  label: string;
  href: string;
  /** Prefix that marks the item active; the href itself when unset. */
  includePath?: string;
  /** Only the exact address marks the item active (group index pages). */
  isExactMatch?: boolean;
  /**
   * Old addresses that now redirect onto a page another entry owns, named
   * here so the redirect still lights the right entry and the reachability
   * test sees an owner.
   */
  alsoActiveAt?: string[];
  icon: LucideIcon;
  /** A branded feature: the sidebar draws its mark in place of `icon`, as its pages do. */
  feature?: FeatureName;
  /**
   * An Enterprise entry offered to a plan that lacks it: the sidebar shows a lock and "Included
   * in Enterprise", and the page opens on its upsell.
   */
  isLocked?: boolean;
}

/** Settings entry active check by path prefix; uses pathname, not router pattern */
export function isSettingsMenuItemActive({
  item,
  pathname,
  search = "",
}: {
  item: SettingsMenuItem;
  pathname: string;
  search?: string;
}): boolean {
  // By prefix, so a detail page (/settings/teams/:team) keeps its owner lit.
  if (item.alsoActiveAt?.some((base) => isPathUnder({ pathname, base }))) return true;
  const [hrefPath = item.href, hrefQuery] = item.href.split("?");
  // An entry whose href opens a tab (?tab=teams) is lit only while the address shows that tab.
  if (hrefQuery) {
    const current = new URLSearchParams(search);
    for (const [key, value] of new URLSearchParams(hrefQuery)) {
      if (current.get(key) !== value) return false;
    }
  }
  if (item.isExactMatch) return pathname === hrefPath;
  return isPathUnder({ pathname, base: item.includePath ?? hrefPath });
}

/** An entry whose href opens one tab of a shared page. */
function opensTab(item: SettingsMenuItem): boolean {
  return item.href.includes("?");
}

/** As above, but an entry for a whole page yields to a lit sibling that opens one of its tabs. */
export function isSettingsMenuItemActiveAmong({
  item,
  siblings,
  pathname,
  search = "",
}: {
  item: SettingsMenuItem;
  siblings: readonly SettingsMenuItem[];
  pathname: string;
  search?: string;
}): boolean {
  if (!isSettingsMenuItemActive({ item, pathname, search })) return false;
  if (opensTab(item)) return true;
  return !siblings.some(
    (sibling) =>
      sibling !== item &&
      opensTab(sibling) &&
      isSettingsMenuItemActive({ item: sibling, pathname, search }),
  );
}

export interface SettingsMenuGroup {
  /**
   * Identifies the group in the collapse-state storage key, so a `label`
   * edit never drops a reader's open/closed state. The `settings-` prefix
   * keeps it clear of the product sidebar, which shares that key space.
   */
  id: string;
  label: string;
  items: SettingsMenuItem[];
}

/**
 * The gates every group builder reads. `hasPermission` takes a plain string,
 * not `platform/app`'s `Permission` union — that union lives in the app's
 * server tree, which a governed web package may not import.
 */
export interface SettingsMenuGates {
  hasPermission: (permission: string) => boolean;
  /**
   * The same check across the whole organization, not just the open project: what an
   * organization page asks, so an entry onto one is offered exactly when the page is.
   */
  hasOrganizationPermission: (permission: string) => boolean;
  isSaaS: boolean;
  hasCloudOps: boolean;
  hosting: Hosting;
  /** Enterprise entries: shown, shown locked, or hidden while the plan has not answered. */
  enterprisePlan: EnterprisePlanGate;
  isLiteMember: boolean;
  hasOpsAccess: boolean;
  isPlatformAdmin: boolean;
  /** `release_braids` answered on; false while it is still loading, so no entry flickers. */
  braidsEnabled: boolean;
  /** The organisation already has braids: shown with the flag off so an admin can end them. */
  braidsPresent?: boolean;
}

export type EnterprisePlanGate = "included" | "locked" | "pending";

/** A plan still in flight offers no Enterprise entry, so none flickers from locked to open. */
export function enterprisePlanGate({
  isEnterprise,
  isLoading,
}: {
  isEnterprise: boolean;
  isLoading: boolean;
}): EnterprisePlanGate {
  if (isEnterprise) return "included";
  if (isLoading) return "pending";
  return "locked";
}

/** An Enterprise entry under the plan gate; permission and lite-member gates stay the caller's. */
function enterpriseEntry({
  item,
  enterprisePlan,
}: {
  item: SettingsMenuItem;
  enterprisePlan: EnterprisePlanGate;
}): SettingsMenuItem[] {
  if (enterprisePlan === "pending") return [];
  return [enterprisePlan === "locked" ? { ...item, isLocked: true } : item];
}

/**
 * The two pages about the reader, not the organization, which is why this group is first.
 * No gates at all: a member who may do nothing else here still has a password to change.
 */
function youGroup(): SettingsMenuGroup {
  return {
    id: "settings-you",
    label: "You",
    items: [
      { label: "Profile", href: "/settings/profile", icon: UserRound },
      { label: "Security", href: "/settings/security", icon: Fingerprint },
    ],
  };
}

function organizationGroup({
  hasPermission,
  hasOrganizationPermission,
  isSaaS,
  enterprisePlan,
  isLiteMember,
}: SettingsMenuGates): SettingsMenuGroup {
  // Whoever pays sees what they pay for, Lite seat or not (the Billing role).
  const seesBilling = !isLiteMember || hasPermission("subscription:manage");
  return {
    id: "settings-organization",
    label: "Organization",
    items: [
      {
        label: "General",
        href: "/settings",
        isExactMatch: true,
        icon: Settings2,
        // The organisation's Braids page is organisation-wide, so it lights no Project entry.
        alsoActiveAt: ["/settings/organization-braids"],
      },
      // Keys sit here rather than in Access, where four enterprise entries
      // came first and left a page most readers use at the bottom of a group
      // they cannot open.
      ...(!isLiteMember ? [{ label: "API keys", href: "/settings/api-keys", icon: KeyRound }] : []),
      ...(!isLiteMember && hasPermission("auditLog:view")
        ? enterpriseEntry({
            item: { label: "Audit log", href: "/settings/audit-log", icon: ScrollText },
            enterprisePlan,
          })
        : []),
      // How the organization signs in; one entry lit on the provider and connectors pages too.
      // Offered only to a reader who may see single sign-on; the page refuses the address as well.
      // On every plan, never locked: only its single sign-on card needs Enterprise
      // (Alex, 2026-10-11).
      ...(!isLiteMember && hasPermission("sso:view")
        ? [{ label: "Authentication", href: "/settings/authentication", icon: LogIn }]
        : []),
      // ADR-203: hostnames the organization points at endpoints staff registered; Cloud only.
      ...(isSaaS && !isLiteMember && hasOrganizationPermission("organization:manage")
        ? [{ label: "Private endpoints", href: "/settings/private-endpoints", icon: Cable }]
        : []),
      ...(seesBilling ? [{ label: "Usage", href: "/settings/usage", icon: Gauge }] : []),
      // Every member may upgrade, Lite included: whoever holds the card pays.
      ...(isSaaS
        ? [
            {
              label: "Plan & billing",
              href: "/settings/subscription",
              icon: CreditCard,
            },
          ]
        : []),
      ...(seesBilling && !isSaaS
        ? [{ label: "License", href: "/settings/license", icon: BadgeCheck }]
        : []),
      ...(!isLiteMember && !isSaaS
        ? [
            { label: "Connect", href: "/settings/connect", icon: Cloud },
            { label: "Checkup", href: "/settings/checkup", icon: Stethoscope },
          ]
        : []),
    ],
  };
}

function accessGroup({
  enterprisePlan,
  hasOrganizationPermission,
}: SettingsMenuGates): SettingsMenuGroup {
  return {
    id: "settings-access",
    label: "People & access",
    items: [
      {
        // On every plan: members, teams and groups are tabs of this one page,
        // and each old address forwards onto its tab, as on main.
        label: "Users",
        href: "/settings/directory",
        includePath: "/settings/directory",
        icon: BookUser,
        alsoActiveAt: [
          "/settings/scim",
          "/settings/groups",
          "/settings/members",
          "/settings/teams",
          "/settings/access",
        ],
      },
      // A shortcut to the Users page's Teams tab, which readers could not find; the tab is
      // offered to an organization manager only, so the entry is too, asked the way the tab
      // asks it. Where both are offered, Users yields team pages to it; a reader without it
      // still sees Users lit there.
      ...(hasOrganizationPermission("organization:manage")
        ? [
            {
              label: "Teams & projects",
              href: "/settings/directory?tab=teams",
              includePath: "/settings/directory",
              icon: UsersRound,
              alsoActiveAt: ["/settings/teams"],
            },
          ]
        : []),
      // Every organization role reads it through `members:view`, Lite included; the page
      // offers its edits to a manager only. Definitions and assignments are two tabs.
      ...enterpriseEntry({
        item: {
          label: "Roles & access",
          href: "/settings/roles",
          icon: ShieldCheck,
          alsoActiveAt: ["/settings/role-bindings"],
        },
        enterprisePlan,
      }),
    ],
  };
}

function aiInfrastructureGroup({ isLiteMember }: SettingsMenuGates): SettingsMenuGroup {
  return {
    id: "settings-ai-infrastructure",
    label: "AI infrastructure",
    items: [
      {
        label: "Model providers",
        href: "/settings/model-providers",
        icon: Brain,
      },
      { label: "Model costs", href: "/settings/model-costs", icon: Coins },
      ...(!isLiteMember ? [{ label: "Secrets", href: "/settings/secrets", icon: Vault }] : []),
    ],
  };
}

function dataControlsGroup({ hasPermission }: SettingsMenuGates): SettingsMenuGroup {
  return {
    id: "settings-data-controls",
    label: "Data controls",
    items: [
      {
        label: "Data retention",
        href: "/settings/data-retention",
        icon: Archive,
      },
      { label: "Data privacy", href: "/settings/data-privacy", icon: EyeOff },
      { label: "Data deletion", href: "/settings/data-deletion", icon: Trash2 },
      ...(hasPermission("triggers:view")
        ? [
            {
              label: "Email suppressions",
              href: "/settings/email-suppressions",
              icon: MailX,
            },
          ]
        : []),
    ],
  };
}

function projectGroup({
  isLiteMember,
  enterprisePlan,
  braidsEnabled,
  braidsPresent = false,
}: SettingsMenuGates): SettingsMenuGroup {
  return {
    id: "settings-project",
    label: "Project",
    items: [
      { label: "General", href: "/settings/project", icon: FolderOpen },
      {
        label: "Annotation scores",
        href: "/settings/annotation-scores",
        icon: Sparkles,
      },
      ...(!isLiteMember
        ? [
            {
              label: "Topic clustering",
              href: "/settings/topic-clustering",
              icon: Network,
            },
          ]
        : []),
      { label: "Integrations", href: "/settings/integrations", icon: Blocks },
      ...(!isLiteMember && (braidsEnabled || braidsPresent)
        ? enterpriseEntry({
            item: {
              label: "Braids",
              href: "/settings/braids",
              icon: Waypoints,
              feature: "braids",
            },
            enterprisePlan,
          })
        : []),
    ],
  };
}

/**
 * The entry the operations attention badge sits on (the legacy sidebar put
 * the same badge on the same link). Named here, not matched in the
 * renderer, so the entry and badge can't drift apart when the address moves.
 */
export const OPS_ATTENTION_HREF = "/ops";

/**
 * The operator console's health pages; with Tools, Instance and Cloud, every internal ops page.
 * A page missing from adminMenu can't be reached from the menu; `opsMenuReachability` pins
 * it against the route table (ops-navigation-v2).
 */
function healthGroup(): SettingsMenuGroup {
  return {
    id: "admin-health",
    label: "Health",
    items: [
      {
        label: "Dashboard",
        href: OPS_ATTENTION_HREF,
        isExactMatch: true,
        // The queues address redirects onto the dashboard, which reads the same queues.
        alsoActiveAt: ["/ops/queues"],
        icon: Activity,
      },
      {
        label: "Event sourcing",
        href: "/ops/event-sourcing",
        // Addresses this workspace owns outside its own prefix: they keep this entry lit
        // while the reader is inside the workspace, and give the reachability test an owner.
        alsoActiveAt: ["/ops/scheduler", "/ops/projections", "/ops/blobs", "/ops/dejaview"],
        icon: Workflow,
      },
      { label: "Upgrades", href: "/ops/upgrades", icon: RefreshCw },
    ],
  };
}

function toolsGroup({
  hasCloudOps,
  hosting,
  isPlatformAdmin,
  hasAgentAccess,
}: AdminMenuGates): SettingsMenuGroup {
  return {
    id: "admin-tools",
    label: "Tools",
    items: [
      { label: "Foundry", href: "/ops/foundry", icon: Anvil },
      // The cloud's gradual-rollout switch, also on a developer's machine; never self-hosted.
      ...(hasCloudOps || hosting === "local"
        ? [{ label: "Feature flags", href: "/ops/feature-flags", icon: Flag }]
        : []),
      // Operators approving their coding agents' access to customers: cloud only, behind the
      // ops_agent_access_enabled flag, which the page itself answers not found without (ADR-202).
      ...(hasCloudOps && isPlatformAdmin && hasAgentAccess
        ? [{ label: "Agent access", href: "/ops/agents", icon: BotMessageSquare }]
        : []),
    ],
  };
}

/** Instance administration, for every instance operator, self-hosted included (§3.5). */
export function instanceGroup(): SettingsMenuGroup {
  return {
    id: "admin-instance",
    label: "Instance",
    items: [
      { label: "Operators", href: "/ops/operators", icon: UserStar },
      { label: "Users", href: "/ops/users", icon: UserCog },
      { label: "Suspensions", href: "/ops/suspensions", icon: UserX },
      { label: "Banned email domains", href: "/ops/banned-email-domains", icon: ShieldBan },
      { label: "Organizations", href: "/ops/organizations", icon: Building2 },
      { label: "Projects", href: "/ops/projects", icon: FolderOpen },
      { label: "Single sign-on", href: "/ops/sso-connections", icon: ShieldUser },
      { label: "Identity lookup", href: "/ops/identity-lookup", icon: UserSearch },
      { label: "Directory sync", href: "/ops/directory-sync", icon: FolderSync },
    ],
  };
}

/** LangWatch's own company tooling, offered only on SaaS (ARCHITECTURE.md §3.5). */
export function cloudAdminGroup(): SettingsMenuGroup {
  return {
    id: "admin-cloud",
    label: "Cloud",
    items: [
      { label: "Subscriptions", href: "/ops/cloud/subscriptions", icon: Receipt },
      { label: "Licenses", href: "/ops/cloud/licenses", icon: Ticket },
      { label: "Self-hosted installs", href: "/ops/cloud/self-hosted-instances", icon: Server },
      { label: "Bug reports", href: "/ops/cloud/bug-reports", icon: Bug },
      { label: "Seat use", href: "/ops/cloud/seat-use", icon: UsersRound },
    ],
  };
}

/** Settings menu data: grouped, iconed, filtered by gates; pure function of its gates */
export function settingsMenu(gates: SettingsMenuGates): SettingsMenuGroup[] {
  const groups: SettingsMenuGroup[] = [
    youGroup(),
    // Right under You: from a project, Settings lands on its General page (ADR-098 amendment).
    projectGroup(gates),
    organizationGroup(gates),
    accessGroup(gates),
    aiInfrastructureGroup(gates),
    dataControlsGroup(gates),
  ];

  return groups.filter((group) => group.items.length > 0);
}

export type AdminMenuGates = Pick<
  SettingsMenuGates,
  "hasCloudOps" | "hosting" | "hasOpsAccess" | "isPlatformAdmin"
> & {
  /** The `ops_agent_access_enabled` system flag. */
  hasAgentAccess: boolean;
};

/** The operator console's menu (/ops): its own sidebar, never appended to Settings. */
export function adminMenu(gates: AdminMenuGates): SettingsMenuGroup[] {
  const groups: SettingsMenuGroup[] = [
    ...(gates.hasOpsAccess ? [healthGroup(), toolsGroup(gates)] : []),
    ...(gates.isPlatformAdmin ? [instanceGroup()] : []),
    ...(gates.isPlatformAdmin && gates.hasCloudOps ? [cloudAdminGroup()] : []),
  ];

  return groups.filter((group) => group.items.length > 0);
}

// What one CLI login on the devices page reaches across organizations. A login from before
// multi-organization logins carries no reach and keeps its one-organization card.

import type { CliSessionCard } from "@langwatch/enterprise-governance-contract";

export type CliLoginReachKind = "all" | "organizations" | "projects";

/** A device card, with what the login reaches when the server says so. */
export type CliLoginCard = CliSessionCard & {
  organizations?: { id: string; name: string }[] | null;
  reach?: CliLoginReachKind | null;
  projectCount?: number | null;
};

export type ReachChip = { label: string; tone: "blue" | "gray" };

/** The chips under a login: what kind of reach it is, then the organizations it reaches. */
export function reachChipsFor(card: CliLoginCard): ReachChip[] {
  if (!card.reach) return [];
  const organizations = (card.organizations ?? []).map((organization): ReachChip => ({
    label: organization.name,
    tone: "gray",
  }));
  if (card.reach === "all") {
    return [{ label: "All your organizations", tone: "blue" }, ...organizations];
  }
  if (card.reach === "projects" && card.projectCount != null) {
    const count = card.projectCount;
    return [
      { label: `${count} ${count === 1 ? "project" : "projects"}`, tone: "gray" },
      ...organizations,
    ];
  }
  return organizations;
}

/** "A", "A and B", "A, B and C". */
function joinNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** The second ask before a login stops working, naming every organization it ends in. */
export function revokeQuestionFor(card: CliLoginCard): string {
  const device = card.hostname ?? card.deviceLabel;
  const names = (card.organizations ?? []).map((organization) => organization.name);
  if (!card.reach || names.length === 0) {
    return `Revoke this device? The CLI on ${card.hostname ?? "this device"} will start failing immediately, and the ingestion keys it minted stop with it.`;
  }
  return `Revoke the login on ${device}? It stops working at once in ${joinNames(names)}. Agents on ${device} that use it get "login revoked" on their next command.`;
}

/** Whether any login on the page reaches more than its own organization's card says. */
export function hasMultiOrganizationLogin(cards: CliLoginCard[]): boolean {
  return cards.some((card) => card.reach != null);
}

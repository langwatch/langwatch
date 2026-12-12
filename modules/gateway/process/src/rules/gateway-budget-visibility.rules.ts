/**
 * Pure steps of opening budgets for one reader (gateway-budget-visibility.service.ts):
 * whose a key or budget is, joining the pages a list reads past hidden budgets, and trimming what
 * a ledger row shows.
 */
import type {
  GatewayBudgetDetail,
  GatewayBudgetPageInput,
  GatewayBudgetPageWithHealth,
  GatewayBudgetReader,
  GatewayOpenedBudgetPage,
} from "@langwatch/gateway-contract";

import {
  hangsOnItsCreator,
  isMarkedPersonal,
  scopeNamesKey,
  type VirtualKeyOwnership,
} from "./gateway-personal-key.rules.ts";

type ShownRow = GatewayBudgetDetail["recentLedger"][number];

/** Where the next page starts; null once a page comes back short, the walk exhausted. */
export function cursorAfter({
  page,
  limit,
}: {
  page: GatewayBudgetPageWithHealth;
  limit: number;
}): GatewayBudgetPageInput["cursor"] {
  const last = page.budgets.at(-1);
  return last && page.budgets.length >= limit ? { createdAt: last.createdAt, id: last.id } : null;
}

/**
 * Where the page after the opened budgets `shown` starts: after the last one served once the page
 * fills, else `readTo`, the cursor after the last page read (null once the walk is exhausted).
 */
export function openedPageCursor({
  shown,
  limit,
  readTo,
}: {
  shown: GatewayBudgetPageWithHealth["budgets"];
  limit: number;
  readTo: GatewayBudgetPageInput["cursor"];
}): GatewayBudgetPageInput["cursor"] {
  const last = shown[limit - 1];
  if (!last) return readTo;
  return shown.length > limit || readTo ? { createdAt: last.createdAt, id: last.id } : null;
}

/** Several pages read as one: spend counts only if every page totalled it. */
export function joinedPages({
  first,
  pages,
  budgets,
  nextCursor,
}: {
  first: GatewayBudgetPageWithHealth;
  pages: readonly GatewayBudgetPageWithHealth[];
  budgets: GatewayBudgetPageWithHealth["budgets"];
  nextCursor: GatewayBudgetPageInput["cursor"];
}): GatewayOpenedBudgetPage {
  return {
    budgets,
    spendAvailable: pages.every((page) => page.spendAvailable),
    readAt: first.readAt,
    scopeReach: new Map(pages.flatMap((page) => [...page.scopeReach])),
    total: first.total,
    nextCursor,
  };
}

/** The keys of the rows `shown` leaves out. */
export function keysLeftOut<Row extends { virtualKeyId: string }>({
  rows,
  shown,
}: {
  rows: readonly Row[];
  shown: readonly Row[];
}): string[] {
  const kept = new Set(shown);
  return rows.filter((row) => !kept.has(row)).map(({ virtualKeyId }) => virtualKeyId);
}

/** A ledger row as the detail screen shows it: without whose key it ran on. */
export function withoutOwner({
  id,
  virtualKeyId,
  amountUsd,
  model,
  status,
  occurredAt,
  virtualKey,
}: ShownRow): ShownRow {
  return { id, virtualKeyId, amountUsd, model, status, occurredAt, virtualKey };
}

/**
 * A ledger row's key: marked personal, unreadable (fails closed), or hanging on a creator whose
 * account is gone. Only rows read the gone creator; a budget's ownership does not.
 */
export function isPersonalRow({
  owner,
  gone,
}: {
  owner: VirtualKeyOwnership | null;
  gone: ReadonlySet<string>;
}): boolean {
  return (
    owner === null ||
    isMarkedPersonal(owner) ||
    (hangsOnItsCreator(owner) && gone.has(owner.createdById))
  );
}

/**
 * Whether a ledger row could be left out for a reader without `virtualKeys:viewOtherPersonal`,
 * decided before any creator's account is read: as {@link isPersonalRow}, but not the reader's own.
 */
export function mayHideRow({
  owner,
  reader,
}: {
  owner: VirtualKeyOwnership | null;
  reader: GatewayBudgetReader;
}): boolean {
  if (owner === null) return true;
  if (isMarkedPersonal(owner)) return !isReader({ userId: owner.principalUserId, reader });
  return hangsOnItsCreator(owner);
}

/** Whether `userId` names the reader; a project key, the system, or a user-less key is no one. */
export function isReader({
  userId,
  reader,
}: {
  userId: string | null | undefined;
  reader: GatewayBudgetReader;
}): boolean {
  if (reader.kind === "projectKey" || reader.kind === "system" || !userId) return false;
  return reader.userId === userId;
}

/** A budget's scope, and whose key its scope id names (null when the organization lacks it). */
type OwnedScope = Readonly<{
  scopeType: string;
  scopeId: string;
  scopeKeyOwner: VirtualKeyOwnership | null;
}>;

/** Whether a budget belongs to one person; a personal key's budget may name no one. */
type BudgetOwnership =
  | { kind: "shared" }
  | { kind: "owned"; userId: string }
  | { kind: "ownerUnnamed" };

/**
 * A key's budget, or an end-user cap on a key, is personal only on the key's own columns. An
 * unreadable key fails closed for its own budget; an end-user cap naming no key is on a project.
 * An unmarked key stays shared once its creator's account is gone.
 */
function budgetOwnership({ scope }: { scope: OwnedScope }): BudgetOwnership {
  if (scope.scopeType === "PRINCIPAL") return { kind: "owned", userId: scope.scopeId };
  if (!scopeNamesKey(scope)) return { kind: "shared" };
  const owner = scope.scopeKeyOwner;
  if (owner === null) {
    return scope.scopeType === "VIRTUAL_KEY" ? { kind: "ownerUnnamed" } : { kind: "shared" };
  }
  if (!isMarkedPersonal(owner)) return { kind: "shared" };
  return owner.principalUserId
    ? { kind: "owned", userId: owner.principalUserId }
    : { kind: "ownerUnnamed" };
}

/** A budget's scope, read for one reader. */
export type ScopeReading = Readonly<{
  scope: OwnedScope;
  reader: GatewayBudgetReader;
}>;

/** For a reader without `virtualKeys:viewOtherPersonal`: shared, or the reader's own. */
export function opensFor({ scope, reader }: ScopeReading): boolean {
  const ownership = budgetOwnership({ scope });
  if (ownership.kind === "shared") return true;
  return ownership.kind === "owned" && isReader({ userId: ownership.userId, reader });
}

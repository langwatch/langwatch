import type { AuditLogApi, AuditLogExportEntry } from "@langwatch/audit-log-contract";
import { z } from "zod";

const ACTION_PREFIX = "dataRetention.";
/** Recorded under the same prefix, yet they work on stored rows and change no setting. */
const ACTIONS_ON_STORED_DATA: ReadonlySet<string> = new Set([
  "dataRetention.triggerRetroactiveUpdate",
  "dataRetention.killMutation",
  "dataRetention.applyScopeRetentionToStoredData",
]);
const PAGE_SIZE = 1_000;

const changedScopeSchema = z.object({
  scope: z.object({ scopeType: z.enum(["ORGANIZATION", "TEAM", "PROJECT"]) }),
});

/** What the audit log knows of an organization's own storage setting. */
export type OrganizationRetentionHistory = Readonly<{
  /** The moment of its oldest entry, of any kind; absent when the log holds none. */
  firstEntryAtMs?: number;
  /** `unclear`: an entry about a storage setting does not say which one. */
  organizationSetting: "untouched" | "changed" | "unclear";
}>;

type Options = Readonly<{
  auditLog: Pick<AuditLogApi, "findForOrganization" | "listEntityHistory">;
}>;

/**
 * Whether anyone set or removed the storage time of an organization, read from the audit log.
 * A change that was refused or made by staff counts too.
 */
export class RetentionChangeHistoryService {
  static create(options: Options): RetentionChangeHistoryService {
    return new RetentionChangeHistoryService(options);
  }

  private constructor(private readonly options: Options) {}

  async getHistory({
    organizationId,
    projectIds,
  }: {
    organizationId: string;
    /** Every project, archived ones included: a change can be recorded under a project alone. */
    projectIds: readonly string[];
  }): Promise<OrganizationRetentionHistory> {
    let firstEntryAtMs: number | undefined;
    const changes: AuditLogExportEntry[] = [];
    let after = { afterMs: 0, afterId: "" };
    let hasMore = true;
    while (hasMore) {
      const page = await this.options.auditLog.findForOrganization({
        organizationId,
        projectIds: [...projectIds],
        ...after,
        limit: PAGE_SIZE,
      });
      firstEntryAtMs ??= page[0]?.createdAt.getTime();
      changes.push(...page.filter(({ action }) => changesSetting(action)));
      const last = page.at(-1);
      if (last) after = { afterMs: last.createdAt.getTime(), afterId: last.id };
      hasMore = page.length === PAGE_SIZE;
    }
    return {
      ...(firstEntryAtMs === undefined ? {} : { firstEntryAtMs }),
      organizationSetting: await this.#organizationSetting(changes),
    };
  }

  /** The listing carries no arguments, so the scope of a change is read per project. */
  async #organizationSetting(
    changes: readonly AuditLogExportEntry[],
  ): Promise<OrganizationRetentionHistory["organizationSetting"]> {
    const scopes = new Map<string, string>();
    const projectIds = new Set(changes.flatMap(({ projectId }) => projectId ?? []));
    for (const projectId of projectIds) {
      const entries = await this.options.auditLog.listEntityHistory({
        projectId,
        actionPrefix: ACTION_PREFIX,
        argumentNames: [],
        limit: PAGE_SIZE,
      });
      for (const { id, args } of entries) {
        const parsed = changedScopeSchema.safeParse(args);
        if (parsed.success) scopes.set(id, parsed.data.scope.scopeType);
      }
    }
    const changed = changes.map(({ id }) => scopes.get(id));
    if (changed.includes("ORGANIZATION")) return "changed";
    return changed.includes(undefined) ? "unclear" : "untouched";
  }
}

function changesSetting(action: string): boolean {
  return action.startsWith(ACTION_PREFIX) && !ACTIONS_ON_STORED_DATA.has(action);
}

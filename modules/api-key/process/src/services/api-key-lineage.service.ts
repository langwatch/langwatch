/**
 * What a key descends from (ADR-210): the keys above it, each of which must be live; the person it
 * answers to, who must be in standing; and the lineage a new key records once, at creation.
 */
import {
  type createApiKeyInputSchema,
  isStaffAccessApiKey,
  lineageInheritedFrom,
} from "@langwatch/api-key-contract";
import { type AuthzApi, OrganizationSuspendedError } from "@langwatch/authz-contract";
import type { Instant } from "@langwatch/time";
import type { z } from "zod";

import type {
  ApiKeyRepository,
  ApiKeyRow,
  KeyLiveness,
} from "../repositories/api-key.repository.ts";
import {
  isDocsSessionKey,
  isKeyLive,
  MAX_KEY_ANCESTRY,
} from "../rules/api-key-held-answer.rules.ts";
import { type KeyLineage, lineageOf, requestingKeyOf } from "../rules/api-key-record.rules.ts";

type ParsedCreate = z.infer<typeof createApiKeyInputSchema>;

export class ApiKeyLineageService {
  static create(input: {
    repository: ApiKeyRepository;
    authz: Pick<AuthzApi, "getStanding">;
    now: () => Instant;
  }): ApiKeyLineageService {
    return new ApiKeyLineageService(input.repository, input.authz, input.now);
  }

  private constructor(
    private readonly repository: ApiKeyRepository,
    private readonly authz: Pick<AuthzApi, "getStanding">,
    private readonly now: () => Instant,
  ) {}

  /** Every key above must be live; a key minted under a docs key, at any depth, answers to it. */
  async getParentLiveness(
    parentApiKeyId: string,
  ): Promise<{ live: boolean; docsSessionSince: Instant | null }> {
    let next: string | null = parentApiKeyId;
    for (let depth = 0; next !== null; depth++) {
      const parent: KeyLiveness | null =
        depth < MAX_KEY_ANCESTRY ? await this.repository.findLivenessById({ id: next }) : null;
      if (!parent || !isKeyLive({ key: parent, now: this.now() }))
        return { live: false, docsSessionSince: null };
      if (isDocsSessionKey({ key: parent }))
        return { live: true, docsSessionSince: parent.createdAt };
      next = parent.parentApiKeyId;
    }
    return { live: true, docsSessionSince: null };
  }

  /** The person a key descends from, else its owner; a key with neither answers to nobody. */
  async personStands(
    row: Pick<ApiKeyRow, "organizationId" | "userId" | "lineageUserId">,
  ): Promise<boolean> {
    const userId = row.lineageUserId ?? row.userId;
    if (!userId) return true;
    const standing = await this.authz.getStanding({ organizationId: row.organizationId, userId });

    return standing.person;
  }

  /** No route mints in an organisation where nobody stands, but an operator's staff access key. */
  async refuseInSuspendedOrganization(parsed: ParsedCreate): Promise<void> {
    if (isStaffAccessApiKey(parsed)) return;
    const standing = await this.authz.getStanding({
      organizationId: parsed.organizationId,
      userId: null,
    });
    if (!standing.organization) throw new OrganizationSuspendedError();
  }

  /** The requesting key, else the parent, is read once, so a chain never walks at request time. */
  async lineageFor(parsed: ParsedCreate): Promise<KeyLineage> {
    const requestingKey = requestingKeyOf({ parsed });
    const requesting =
      requestingKey.kind === "key"
        ? await this.repository.findById({ id: requestingKey.id })
        : null;

    return lineageOf({
      parsed,
      requesting: requesting && lineageInheritedFrom({ key: requesting }),
    });
  }
}

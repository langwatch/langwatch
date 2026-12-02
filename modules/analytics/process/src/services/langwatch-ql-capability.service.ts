/**
 * @see ./langwatch-ql-access-model.service.ts — the key map this value is looked up in
 * @see ../rules/langwatch-ql-query-walk.rules.ts — the `SETTINGS` refusal that clause depends on
 * @see specs/lwql/api.feature
 */

import { createHash } from "node:crypto";

import { LWQL_MAX_NAMED_PROJECTS } from "@langwatch/analytics-contract/langwatch-ql-limits";

import {
  type LangWatchQLCapabilityDomain,
  PLAIN_CAPABILITY_DOMAIN,
} from "../repositories/langwatch-ql-executor.repository.ts";

/**
 * The most projects one tenant capability may carry, 65 bytes each in the statement's own SETTINGS
 * clause (the body, never the URL): an implausibly wide key is a named failure, not a truncated
 * set. Only a pushed run's project ids ride in the URL, as the key-map check's parameter.
 */
export const LWQL_TENANT_CAPABILITY_MAX_PROJECTS = LWQL_MAX_NAMED_PROJECTS;

/** Versions the organisation-bound hash, so a later binding cannot collide with this one. */
const ORGANISATION_BOUND_PREFIX = "lwql:org:v1:";

/** Derives the tenant capability a LangWatchQL query is executed under. */
export class LangWatchQLCapabilityService {
  static create(): LangWatchQLCapabilityService {
    return new LangWatchQLCapabilityService();
  }

  private constructor() {}

  /**
   * The tenant capability for a project, as the key map stores it.
   * @param secret - the project's LangWatchQL secret (`Project.lwqlKey`)
   */
  tenantCapability({ secret }: { secret: string }): string {
    if (!secret) {
      throw new Error("LangWatchQL tenant capability requires a non-empty secret");
    }

    return keyMapToken(secret);
  }

  /**
   * A project's capability on its organisation's own server with a pushed key map:
   * `sha256("lwql:org:v1:" + organizationId + ":" + lwqlKey)`, which no other server's map holds.
   */
  organisationBoundCapability({
    organizationId,
    secret,
  }: {
    organizationId: string;
    secret: string;
  }): string {
    if (!organizationId) {
      throw new Error("LangWatchQL organisation-bound capability requires an organisation id");
    }
    if (!secret) {
      throw new Error("LangWatchQL tenant capability requires a non-empty secret");
    }

    return keyMapToken(`${ORGANISATION_BOUND_PREFIX}${organizationId}:${secret}`);
  }

  /**
   * The capability for every project a caller may read, in the placement's domain: each project's
   * hash, sorted, deduplicated and comma-joined, which the row policy splits back into a set. An
   * empty set derives `''`, the profile's default, which no key hash equals: zero rows.
   */
  tenantCapabilitySet({
    secrets,
    domain = PLAIN_CAPABILITY_DOMAIN,
  }: {
    secrets: readonly string[];
    domain?: LangWatchQLCapabilityDomain;
  }): string {
    if (secrets.length > LWQL_TENANT_CAPABILITY_MAX_PROJECTS) {
      throw new Error(
        `LangWatchQL tenant capability spans ${secrets.length} projects, over the ` +
          `${LWQL_TENANT_CAPABILITY_MAX_PROJECTS} cap — narrow the key's project scope`,
      );
    }
    const hashOf = (secret: string): string =>
      domain.kind === "organisation"
        ? this.organisationBoundCapability({ organizationId: domain.organizationId, secret })
        : this.tenantCapability({ secret });
    const hashes = new Set(secrets.map(hashOf));

    return [...hashes].toSorted().join(",");
  }
}

/** The key-map lookup token: plain sha256-hex, because `KeyHash` is matched by equality. */
function keyMapToken(material: string): string {
  return createHash("sha256").update(material).digest("hex");
}

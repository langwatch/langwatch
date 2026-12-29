/**
 * The organization module installed for real with the user module as its peer, over the Postgres
 * test database (a fleet scan pages ids in its collation, ADR-202) or over memory (ADR-218).
 */
import { randomBytes } from "node:crypto";

import type { AuthzApi } from "@langwatch/authz-contract";
import type { BillingApi } from "@langwatch/enterprise-billing-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import { type EventReadSeat, EventSourcing, InMemoryProcessStore } from "@langwatch/eventing";
import type { NotificationService } from "@langwatch/notification-contract";
import { OrganizationApi } from "@langwatch/organization-contract";
import { organizationProcessModule } from "@langwatch/organization-process";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { createApp } from "@langwatch/process";
import {
  aesEncryption,
  memoryObjectStorage,
  memoryStores,
  type StoresMemberSource,
} from "@langwatch/process-stores";
import { SecretsChain, SecretsResolver } from "@langwatch/secrets";
import { createTestLogger } from "@langwatch/test-harness";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { clickHouseQueryClientDouble } from "@langwatch/test-harness/client-doubles/clickhouse";
import { memoryRedisDouble } from "@langwatch/test-harness/client-doubles/redis";
import { userProcessModule } from "@langwatch/user-process";

/** The organization module's `OrganizationApi`, booted over `prisma`; stop the runtime after. */
export function organizationsOver({ prisma }: { prisma: PrismaClient }) {
  const members: Record<string, unknown> = {
    prisma,
    encryption: aesEncryption(randomBytes(32)),
    redis: memoryRedisDouble(),
    clickhouse: clickHouseQueryClientDouble(),
    objectStorage: memoryObjectStorage(),
    eventReadSeat: createApiFixture<EventReadSeat>({}, "eventReadSeat (unread by a scan)"),
  };
  return organizationsOn({
    stores: { tier: "live", order: Object.keys(members), read: (name) => members[name] },
  });
}

/** The organization module over its memory repositories: the real services, no database. */
export function organizationsInMemory() {
  return organizationsOn({ stores: memoryStores() });
}

async function organizationsOn({ stores }: { stores: StoresMemberSource }) {
  const secrets = SecretsResolver.over(SecretsChain.start({ environment: {} }));
  const runtime = await createApp({
    role: "api",
    secrets: (owner, declared) => secrets.scopeTo(owner, declared),
  })
    .withModules([organizationProcessModule, userProcessModule])
    .withStores(stores)
    .withEventing(
      new EventSourcing({
        enabled: false,
        participation: "consume",
        processStore: InMemoryProcessStore.createForTesting(),
      }),
    )
    .withObservability((observability) => observability.withLogging(createTestLogger().logger))
    .withConfig({
      organization: {
        slackApiBase: "https://slack.com/api",
        signUp: {
          mode: "open",
          allowedDomains: [],
          adminEmails: [],
          disposableEmails: undefined,
          screening: undefined,
          screeningModel: undefined,
          screeningPromptProject: undefined,
          companySeriesWindowHours: 48,
          companySeriesMinMatches: 2,
          runnerGate: true,
          slackChannelId: undefined,
          restrictEmailAliases: false,
        },
        publicBaseUrl: undefined,
        gateway: { internalUrl: undefined, publicUrl: undefined, legacyUrl: undefined },
        isSaas: false,
      },
      user: {
        publicBaseUrl: undefined,
        passkeysEnabled: false,
        mfaEnrollmentOpen: false,
        localPasswords: false,
      },
    })
    .provide({
      authz: createApiFixture<AuthzApi>(),
      billing: createApiFixture<BillingApi>(),
      entitlement: createApiFixture<EntitlementApi>(),
      identity: createApiFixture(),
      notification: createApiFixture<NotificationService>(),
      role: createApiFixture(),
      auth: createApiFixture(),
      "stored-object": createApiFixture(),
      // The placement switch's channel binds here; no scan founds an organization by sign-up.
      "feature-flag": createApiFixture({}, "FeatureFlagApi"),
      // The sign-up decision model's channel binds here; no scan asks it.
      "instant-eval-judge": createApiFixture({}, "InstantEvalJudgeApi"),
      // The sign-up decision prompt's channel binds here; no scan asks it.
      prompt: createApiFixture({}, "PromptApi"),
      // The sign-up screening's trace channel binds here; no scan asks it.
      trace: createApiFixture({}, "TraceApi"),
      licensing: createApiFixture({
        isPlatformSsoLicensed: async () => true,
        getPlatformSsoLicence: async () => "licensed",
      }),
    })
    .boot();
  return { organizations: runtime.service(OrganizationApi), stop: () => runtime.stop() };
}

/** A cursor as handed out before the scan was bounded: the function's name and a key. */
export function cursorBeforeTheScan({ name, key }: { name: string; key: string }): string {
  return Buffer.from(JSON.stringify({ f: name, k: key })).toString("base64url");
}

type Page<Row> = { items: Row[]; nextCursor: string | null };

/** Every page of a scan, following each `nextCursor`, and the organizations each call checked. */
export async function walkPages<Row>({
  read,
  checked,
  calls = 100,
}: {
  read: (cursor: string | undefined) => Promise<Page<Row>>;
  checked: { count: number };
  calls?: number;
}): Promise<{ rows: Row[]; checksPerCall: number[] }> {
  const rows: Row[] = [];
  const checksPerCall: number[] = [];
  let cursor: string | undefined;
  for (let call = 0; call < calls; call += 1) {
    checked.count = 0;
    const page = await read(cursor);
    checksPerCall.push(checked.count);
    rows.push(...page.items);
    if (page.nextCursor === null) return { rows, checksPerCall };
    cursor = page.nextCursor;
  }
  throw new Error("the walk never reached its last page");
}

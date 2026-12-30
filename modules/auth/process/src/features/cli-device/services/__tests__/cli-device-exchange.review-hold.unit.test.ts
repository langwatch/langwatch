/**
 * `langwatch login` mints no API key for an account that waits on sign-up review (ADR-223
 * decision 3): the exchange refuses as the door refuses a route marked `mintsCredential`, and a
 * login that reaches every organization grows no key while the hold lasts.
 * @see specs/auth/sign-up-screening.feature
 */
import type { ApiKeyApi, CliKeySelection } from "@langwatch/api-key-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { OrganizationNotFoundError } from "@langwatch/organization-contract";
import { ProjectNotFoundError } from "@langwatch/project-contract";
import { MemorySharedCredentialStore } from "@langwatch/secrets/shared-credential";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { nowInstant, Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { MemoryCliDeviceSettlementChannel } from "../../../../channels/memory/memory.cli-device-settlement.channel.ts";
import { MemoryCliDeviceSessionRepository } from "../../../../repositories/memory/memory.cli-device-session.repository.ts";
import type { CliDeviceDirectory } from "../cli-device-directory.service.ts";
import { CliDeviceExchangeService } from "../cli-device-exchange.service.ts";
import type { CliDeviceFlowCollaborators } from "../cli-device-flow.service.ts";
import { CliDeviceKeysService } from "../cli-device-keys.service.ts";
import { CliDeviceLoginService } from "../cli-device-login.service.ts";
import { CliDeviceSessionService } from "../cli-device-session.service.ts";

const USER_ID = "user_sam";
const ORGANIZATION_ID = "org_acme1001";
const SELECTION: CliKeySelection = {
  bindings: [{ scopeType: "ORGANIZATION", scopeId: ORGANIZATION_ID }],
  permissions: ["traces:view"],
};

/** The exchange over the real session service, with the review hold's answer set per test. */
function exchangeWorld({ held }: { held: boolean }) {
  const sessions = CliDeviceSessionService.create({
    store: MemoryCliDeviceSessionRepository.create({ now: () => Date.now() }),
    settlements: MemoryCliDeviceSettlementChannel.create(),
    rotations: MemorySharedCredentialStore.create({ now: () => nowInstant() }),
  });
  const minted: string[] = [];
  const asked: string[] = [];
  const directory: CliDeviceDirectory = {
    getOrganizationIdBySsoDomain: () => Promise.reject(new OrganizationNotFoundError()),
    getPerson: () =>
      Promise.resolve({ id: USER_ID, name: "Sam Jones", email: "sam.jones@acme.io" }),
    getOrganization: (id) => Promise.resolve({ id, name: "Northwind 7 Systems", slug: id }),
    maxSessionDurationDays: () => Promise.resolve(0),
    hasActiveMembership: () => Promise.resolve(true),
    findActiveMemberRole: () => Promise.resolve("ADMIN"),
    getLiveProject: () => Promise.reject(new ProjectNotFoundError()),
    listActiveOrganizationIds: () => Promise.resolve([ORGANIZATION_ID]),
    findLiveProjectAnywhere: () => Promise.resolve(null),
    getLiveProjectByRef: () => Promise.reject(new ProjectNotFoundError()),
    isHeldForReview: ({ userId }) => {
      asked.push(userId);
      return Promise.resolve(held);
    },
  };
  const flow: CliDeviceFlowCollaborators = {
    sessions: () => sessions,
    directory: () => directory,
    session: () => Promise.resolve(null),
    apiKeys: () =>
      createApiFixture<ApiKeyApi>({
        mintCliLoginKey: ({ organizationId }) => {
          minted.push(organizationId);
          return Promise.resolve({
            token: "sk-lw-placeholder",
            apiKeyId: `key_${organizationId}`,
            scope: { kind: "organization", projectIds: [], permissions: ["traces:view"] },
          });
        },
        revokeCliLoginKeysForDevice: () => Promise.resolve({ revoked: 0 }) as never,
        extendCliLoginKeyExpiry: () => Promise.resolve(),
      }),
    ensurePersonalWorkspace: () => Promise.resolve({ kind: "pending" }) as never,
    canViewProject: () => Promise.resolve(true),
    featureFlags: () =>
      createApiFixture<FeatureFlagApi>({ isEnabled: () => Promise.resolve(true) }),
    audit: () => Promise.resolve(),
    publicBaseUrl: () => "https://app.langwatch.example",
    noticeSignIn: () => Promise.resolve(),
  };
  const keys = CliDeviceKeysService.create({ flow });
  const logins = CliDeviceLoginService.create({ flow, keys });
  const exchange = CliDeviceExchangeService.create({ flow, keys, logins });

  /** A device code the person approved with a key selection, as `langwatch login` polls it. */
  const approved = async () => {
    const record = await sessions.startDeviceCode({ credentialType: "device_session" });
    await sessions.approveDeviceCode({
      deviceCode: record.device_code,
      userId: USER_ID,
      organizationId: ORGANIZATION_ID,
      keySelection: SELECTION,
    });
    return record.device_code;
  };
  const poll = (deviceCode: string) =>
    exchange.exchangeDeviceCode({ raw: JSON.stringify({ device_code: deviceCode }) });

  return { approved, poll, logins, minted, asked, sessions };
}

describe("exchanging an approved device code for a CLI session", () => {
  describe("when the person's account waits on sign-up review", () => {
    /** @scenario "The CLI login mints no key for an account under review" */
    it("refuses with account_under_review and mints no key", async () => {
      const world = exchangeWorld({ held: true });
      const deviceCode = await world.approved();

      await expect(world.poll(deviceCode)).rejects.toMatchObject({
        code: "account_under_review",
        httpStatus: 403,
      });
      expect(world.minted).toEqual([]);
      expect(world.asked).toEqual([USER_ID]);
    });

    /** @scenario "The CLI login mints no key for an account under review" */
    it("keeps the code redeemable, so the CLI's next poll is not told to slow down", async () => {
      const world = exchangeWorld({ held: true });
      const deviceCode = await world.approved();
      await expect(world.poll(deviceCode)).rejects.toMatchObject({ code: "account_under_review" });

      await expect(world.sessions.claimExchange(deviceCode)).resolves.toBe(true);
    });
  });

  describe("when the person's account does not wait on review", () => {
    it("mints the key and the session", async () => {
      const world = exchangeWorld({ held: false });
      const deviceCode = await world.approved();

      await expect(world.poll(deviceCode)).resolves.toBeDefined();
      expect(world.minted).toEqual([ORGANIZATION_ID]);
    });
  });
});

describe("refreshing a login that reaches every organization", () => {
  const refresh = (world: ReturnType<typeof exchangeWorld>) =>
    world.logins.admitLogin({
      record: {
        user_id: USER_ID,
        organization_id: ORGANIZATION_ID,
        issued_at: Temporal.Now.instant().epochMilliseconds,
        expires_at: Temporal.Now.instant().add({ hours: 1 }).epochMilliseconds,
      },
      login: {
        reach: { kind: "all" },
        management: false,
        device_label: "laptop",
        parts: [],
        removed: [],
      },
    });

  /** @scenario "The CLI login mints no key for an account under review" */
  it("mints no key for an organization joined since while the account waits on review", async () => {
    const world = exchangeWorld({ held: true });

    await expect(refresh(world)).resolves.toEqual({ kind: "lost_everywhere" });
    expect(world.minted).toEqual([]);
  });

  it("mints one for it once the account is clear", async () => {
    const world = exchangeWorld({ held: false });

    await expect(refresh(world)).resolves.toMatchObject({ kind: "admitted" });
    expect(world.minted).toEqual([ORGANIZATION_ID]);
  });
});

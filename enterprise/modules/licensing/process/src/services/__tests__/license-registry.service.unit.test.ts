import {
  LicenseGenerationService,
  NodeLicenseCryptographyService,
} from "@langwatch/enterprise-license-signing";
import {
  IssuedLicenseNotActiveError,
  IssuedLicenseNotFoundError,
  LicenseAlreadyRegisteredError,
  LicenseAlreadyReissuedError,
  OrganizationNotFoundError,
  LicenseKeyInvalidError,
  LicenseOverageMaxRequiresOverageError,
  LicenseSigningNotConfiguredError,
  type IssuedLicenseCustomerRecord,
  type IssuedLicenseFilters,
} from "@langwatch/enterprise-licensing-contract";
import { registryHashForToken } from "@langwatch/gateway-contract";
import { UNLIMITED } from "@langwatch/plans";
import { Temporal, type Instant } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import {
  TEST_PRIVATE_KEY,
  TEST_PUBLIC_KEY,
} from "../../__tests__/fixtures/license-keys.fixture.ts";
import { MemoryIssuedLicenseRepository } from "../../repositories/memory/memory.issued-license.repository.ts";
import type { ConnectManagedKeys } from "../license-registry.service.ts";
import { LicenseRegistryService } from "../license-registry.service.ts";

const NOW: Instant = Temporal.Instant.from("2026-01-01T00:00:00.000Z");
const TERM_END: Instant = Temporal.Instant.from("2027-01-01T00:00:00.000Z");

class RecordingCustomers {
  readonly marked: string[] = [];

  async findById(id: string): Promise<IssuedLicenseCustomerRecord | null> {
    return id === "missing" ? null : { id, name: "ACME" };
  }

  async recordSelfHostedCustomerLicensed({ id }: { id: string; name: string }): Promise<void> {
    this.marked.push(id);
  }
}

class RecordingManagedKeys {
  readonly retired: string[] = [];
  readonly invalidated: string[] = [];
  readonly licensed: Parameters<ConnectManagedKeys["setLicense"]>[0][] = [];
  readonly published: { virtualKeyId: string; services: string[] }[] = [];

  async issue(): Promise<void> {}

  async retire({ virtualKeyId }: { virtualKeyId: string }): Promise<void> {
    this.retired.push(virtualKeyId);
  }

  async invalidate({ virtualKeyId }: { virtualKeyId: string }): Promise<void> {
    this.invalidated.push(virtualKeyId);
  }
  async setConnectServices({
    virtualKeyId,
    services,
  }: {
    virtualKeyId: string;
    services: readonly string[];
  }): Promise<void> {
    this.published.push({ virtualKeyId, services: [...services] });
  }
  async setLicense(facts: Parameters<ConnectManagedKeys["setLicense"]>[0]): Promise<void> {
    this.licensed.push(facts);
  }
}

class RecordingBudgets {
  readonly synced: string[] = [];
  readonly operators: string[] = [];

  async sync({
    organizationId,
    operatorId,
  }: {
    organizationId: string;
    operatorId: string;
  }): Promise<void> {
    this.synced.push(organizationId);
    this.operators.push(operatorId);
  }
}

type IssuedLicenseStore = MemoryIssuedLicenseRepository;

/** The table's own refusal of a duplicate, reported the way Prisma reports it. */
function uniqueViolation({ column }: { column: string }): Error {
  return Object.assign(new Error(`unique constraint on ${column}`), {
    code: "P2002",
    meta: { target: [column] },
  });
}

function harness({
  signingKey = TEST_PRIVATE_KEY,
  organizations = new RecordingCustomers(),
  over = (store) => store,
}: {
  signingKey?: string;
  organizations?: RecordingCustomers;
  over?: (store: IssuedLicenseStore) => IssuedLicenseStore;
} = {}) {
  const repository = over(MemoryIssuedLicenseRepository.create());
  const managedKeys = new RecordingManagedKeys();
  const contractBudgets = new RecordingBudgets();
  const cryptography = NodeLicenseCryptographyService.create({ publicKey: TEST_PUBLIC_KEY });
  const registry = LicenseRegistryService.create({
    repository,
    organizations,
    managedKeys,
    contractBudgets,
    cryptography,
    generation: LicenseGenerationService.create(cryptography),
    signingKey: () => signingKey,
    now: () => NOW,
  });
  return {
    registry,
    repository,
    organizations,
    managedKeys,
    contractBudgets,
    cryptography,
  };
}

type IssueInput = Parameters<LicenseRegistryService["issue"]>[0];

function issueInput(overrides: Partial<IssueInput> = {}): IssueInput {
  const base: IssueInput = {
    customer: { organizationId: "org-acme" },
    email: "ops@example.com",
    planType: "ENTERPRISE",
    maxMembers: 50,
    expiresAt: TERM_END,
    operatorId: "operator-1",
  };
  return Object.assign(base, overrides);
}

describe("the license registry", () => {
  /** @scenario "A license issued from the admin console is recorded" */
  /** @scenario A customer organization is marked as a self-hosted customer */
  /** @scenario Issuing a license never asks the operator for the private key */
  it("records the license it signs, active, linked and unbound", async () => {
    const { registry, organizations, contractBudgets } = harness();

    const { licenseKey, license } = await registry.issue(issueInput());

    expect(licenseKey).not.toBe("");
    expect(license.organizationId).toBe("org-acme");
    expect(license.maxMembers).toBe(50);
    expect(license.issuedById).toBe("operator-1");
    expect(license.status).toBe("active");
    expect(license.instanceId).toBeNull();
    expect(organizations.marked).toEqual(["org-acme"]);
    expect(contractBudgets.synced).toEqual(["org-acme"]);
  });

  async function threeLicenses() {
    const harnessed = harness();
    const { registry } = harnessed;
    await registry.issue(issueInput({ email: "ops@customer.com" }));
    const { license: revoked } = await registry.issue(issueInput({ email: "it@customer.com" }));
    await registry.revoke({ id: revoked.id, reason: "test", operatorId: "operator-1" });
    await registry.issue(issueInput({ email: "selfhost-dogfood@langwatch.ai" }));
    return harnessed;
  }

  const emails = (page: { licenses: { email: string }[] }) =>
    page.licenses.map((license) => license.email).toSorted();

  /** @scenario The license list filters by status and by who the license is for */
  it("lists by status and by audience, each alone or together", async () => {
    const { registry } = await threeLicenses();
    const list = (filters: IssuedLicenseFilters) =>
      registry.list({ page: 0, pageSize: 10, ...filters });

    expect(emails(await list({ status: "active", audience: "customer" }))).toEqual([
      "ops@customer.com",
    ]);
    expect(emails(await list({ status: "inactive" }))).toEqual(["it@customer.com"]);
    expect(emails(await list({ audience: "internal" }))).toEqual(["selfhost-dogfood@langwatch.ai"]);
    expect((await list({})).total).toBe(3);
  });

  /** @scenario Each license filter choice says how many licenses it would list */
  it("counts each choice with the other filter applied", async () => {
    const { registry } = await threeLicenses();

    const page = await registry.list({
      page: 0,
      pageSize: 10,
      status: "active",
      audience: "customer",
    });

    expect(page.counts).toEqual({ active: 1, inactive: 1, customer: 1, internal: 1, all: 3 });
  });

  /** @scenario A license is written only once its customer is marked */
  it("writes no row when marking the customer fails, so issuing again is not a duplicate", async () => {
    class FailingCustomers extends RecordingCustomers {
      failing = true;

      override async recordSelfHostedCustomerLicensed(customer: {
        id: string;
        name: string;
      }): Promise<void> {
        if (this.failing) throw new Error("the organization store is down");
        await super.recordSelfHostedCustomerLicensed(customer);
      }
    }
    const organizations = new FailingCustomers();
    const { registry, repository } = harness({ organizations });

    await expect(registry.issue(issueInput())).rejects.toThrow("the organization store is down");
    expect(await repository.findAllByOrganization("org-acme")).toEqual([]);

    organizations.failing = false;
    await expect(registry.issue(issueInput())).resolves.toMatchObject({
      license: { organizationId: "org-acme" },
    });
  });

  /** @scenario "The registry stores a hash of the token, not the token" */
  it("stores the second hash of the token and never the token itself", async () => {
    const { registry, repository, cryptography } = harness();

    const { licenseKey, license } = await registry.issue(issueInput());

    const token = cryptography.getLicenseToken(licenseKey);
    const row = await repository.findById(license.id);
    expect(row?.tokenHash).toBe(await registryHashForToken(token));
    expect(row?.tokenHash).not.toBe(token);
    expect(JSON.stringify(row)).not.toContain(licenseKey);
  });

  /** @scenario "Issuing is refused when no signing key is configured" */
  it("refuses to issue when the deployment holds no signing key", async () => {
    const { registry } = harness({ signingKey: "" });

    await expect(registry.issue(issueInput())).rejects.toBeInstanceOf(
      LicenseSigningNotConfiguredError,
    );
  });

  /** @scenario "A license is issued only for an organization that exists" */
  it("refuses an organization id that names no organization and records nothing", async () => {
    const { registry } = harness();

    await expect(
      registry.issue(issueInput({ customer: { organizationId: "missing" } })),
    ).rejects.toBeInstanceOf(OrganizationNotFoundError);
    expect((await registry.list({ page: 0, pageSize: 10 })).total).toBe(0);
  });

  /** @scenario "Registering the same license twice is refused" */
  it("refuses the same license a second time and leaves the first row alone", async () => {
    const { registry } = harness();
    const { licenseKey } = await registry.issue(issueInput());

    await expect(registry.record({ licenseKey, source: "SCRIPT" })).rejects.toBeInstanceOf(
      LicenseAlreadyRegisteredError,
    );
  });

  /** @scenario The same license written twice at once is still refused by name */
  it("refuses a second write that got past the duplicate check as already registered", async () => {
    const { registry } = harness({
      over: (store) =>
        new Proxy(store, {
          get: (target, property) => {
            if (property === "findByTokenHash") return async () => null;
            const member: unknown = Reflect.get(target, property, target);
            return typeof member === "function" ? member.bind(target) : member;
          },
        }),
    });
    const { licenseKey } = await registry.issue(issueInput());

    const refusal = await registry.record({ licenseKey, source: "SCRIPT" }).catch((error) => error);

    expect(refusal).toBeInstanceOf(LicenseAlreadyRegisteredError);
  });

  /** @scenario A reissue names the constraint the table refused it on */
  it("names a reissue clash on the replaced license, and one on the license itself", async () => {
    const refused: { column: string | null } = { column: null };
    const { registry } = harness({
      over: (store) =>
        Object.create(store, {
          create: {
            value: (draft: Parameters<IssuedLicenseStore["create"]>[0]) =>
              refused.column
                ? Promise.reject(uniqueViolation({ column: refused.column }))
                : store.create(draft),
          },
        }),
    });
    const { license } = await registry.issue(issueInput());
    const reissue = () =>
      registry.reissue({
        id: license.id,
        maxMembers: 80,
        expiresAt: TERM_END,
        operatorId: "operator-3",
      });

    refused.column = "replacesId";
    await expect(reissue()).rejects.toBeInstanceOf(LicenseAlreadyReissuedError);

    refused.column = "tokenHash";
    await expect(reissue()).rejects.toBeInstanceOf(LicenseAlreadyRegisteredError);
  });

  /** @scenario "Revoking a license" */
  /** @scenario Revoking a license revokes its managed key */
  it("revokes the row and ends its managed key first", async () => {
    const { registry, repository, managedKeys } = harness();
    const { license } = await registry.issue(issueInput());
    await repository.update(license.id, { virtualKeyId: "vk-live" });

    const revoked = await registry.revoke({
      id: license.id,
      operatorId: "operator-2",
      reason: "contract ended",
    });

    expect(revoked.status).toBe("revoked");
    expect(revoked.revokedById).toBe("operator-2");
    expect(revoked.revokedReason).toBe("contract ended");
    expect(managedKeys.retired).toEqual(["vk-live"]);
  });

  /** @scenario "Retiring an unused key is refused once an install has bound the license" */
  it("refuses to retire an unused key an install has bound, and keeps it live", async () => {
    const { registry, repository, managedKeys } = harness();
    const { license } = await registry.issue(issueInput());
    await repository.update(license.id, { virtualKeyId: "vk-live", instanceId: "install-1" });

    await expect(
      registry.revoke({
        id: license.id,
        operatorId: "operator-2",
        reason: "unused",
        unusedOnly: true,
      }),
    ).rejects.toMatchObject({ code: "license_in_use" });

    expect((await repository.findById(license.id))?.revokedAt).toBeNull();
    expect(managedKeys.retired).toEqual([]);
  });

  /** @scenario "A bind and an unused-key revoke racing on one license cannot both win" */
  it("refuses the revoke when a bind lands between its read and its write", async () => {
    const { registry, repository, managedKeys } = harness();
    const { license } = await registry.issue(issueInput());
    const revokeUnbound = repository.revokeUnbound.bind(repository);
    repository.revokeUnbound = async (params) => {
      await repository.bindInstance({ id: license.id, instanceId: "install-1", at: NOW });
      return revokeUnbound(params);
    };

    await expect(
      registry.revoke({ id: license.id, operatorId: "op", reason: "unused", unusedOnly: true }),
    ).rejects.toMatchObject({ code: "license_in_use" });

    const row = await repository.findById(license.id);
    expect(row?.instanceId).toBe("install-1");
    expect(row?.revokedAt).toBeNull();
    expect(managedKeys.retired).toEqual([]);
  });

  /** @scenario "A bind and an unused-key revoke racing on one license cannot both win" */
  it("refuses a bind that arrives after an unused-key revoke", async () => {
    const { registry, repository } = harness();
    const { license } = await registry.issue(issueInput());

    await registry.revoke({ id: license.id, operatorId: "op", reason: "unused", unusedOnly: true });

    expect(
      await repository.bindInstance({ id: license.id, instanceId: "install-1", at: NOW }),
    ).toBe(false);
    expect((await repository.findById(license.id))?.revokedAt).toEqual(NOW);
  });

  /** @scenario "An unused-key revoke ends the managed key before it marks the license" */
  it("leaves the license live when ending its key fails, and finishes on the next revoke", async () => {
    const { registry, repository, managedKeys } = harness();
    const { license } = await registry.issue(issueInput());
    await repository.update(license.id, { virtualKeyId: "vk-unused" });
    const retire = managedKeys.retire.bind(managedKeys);
    managedKeys.retire = async () => {
      throw new Error("gateway unreachable");
    };
    const unused = { id: license.id, operatorId: "op", reason: "unused", unusedOnly: true };

    await expect(registry.revoke(unused)).rejects.toThrow("gateway unreachable");
    expect((await repository.findById(license.id))?.revokedAt).toBeNull();
    managedKeys.retire = retire;
    const retried = await registry.revoke(unused);

    expect(retried.status).toBe("revoked");
    expect(managedKeys.retired).toEqual(["vk-unused"]);
  });

  describe("given gateway attaches a key while a bound license is being revoked", () => {
    const attachingOnce = async () => {
      const setup = harness();
      const { license } = await setup.registry.issue(issueInput());
      await setup.repository.bindInstance({ id: license.id, instanceId: "install-1", at: NOW });
      const revokeHolding = setup.repository.revokeHolding.bind(setup.repository);
      let attached = false;
      setup.repository.revokeHolding = async (params) => {
        if (!attached) {
          attached = true;
          await setup.repository.update(license.id, { virtualKeyId: "vk-new" });
        }
        return revokeHolding(params);
      };
      const revoke = () =>
        setup.registry.revoke({ id: license.id, operatorId: "op", reason: "leaked" });
      return { ...setup, license, revoke };
    };

    /** @scenario "A revoke ends a key that attached while it ran" */
    it("ends the new key before it marks the license revoked", async () => {
      const { revoke, managedKeys } = await attachingOnce();

      const revoked = await revoke();

      expect(revoked.status).toBe("revoked");
      expect(managedKeys.retired).toEqual(["vk-new"]);
    });

    /** @scenario "A revoke ends a key that attached while it ran" */
    it("leaves the license live when ending the new key fails, and a retry finishes", async () => {
      const { revoke, managedKeys, repository, license } = await attachingOnce();
      const retire = managedKeys.retire.bind(managedKeys);
      managedKeys.retire = async () => {
        throw new Error("gateway unreachable");
      };

      await expect(revoke()).rejects.toThrow("gateway unreachable");
      const live = await repository.findById(license.id);
      expect(live?.revokedAt).toBeNull();
      expect(live?.virtualKeyId).toBe("vk-new");

      managedKeys.retire = retire;
      expect((await revoke()).status).toBe("revoked");
      expect(managedKeys.retired).toEqual(["vk-new"]);
    });
  });

  /** @scenario "An install that binds while its unused key is being ended gets a fresh key" */
  it("keeps a license an install bound mid-revoke live, and lets go of the ended key", async () => {
    const { registry, repository, managedKeys } = harness();
    const { license } = await registry.issue(issueInput());
    await repository.update(license.id, { virtualKeyId: "vk-unused" });
    const retire = managedKeys.retire.bind(managedKeys);
    managedKeys.retire = async (params) => {
      await retire(params);
      await repository.bindInstance({ id: license.id, instanceId: "install-1", at: NOW });
    };

    await expect(
      registry.revoke({ id: license.id, operatorId: "op", reason: "unused", unusedOnly: true }),
    ).rejects.toMatchObject({ code: "license_in_use" });

    const row = await repository.findById(license.id);
    expect(managedKeys.retired).toEqual(["vk-unused"]);
    expect(row?.revokedAt).toBeNull();
    expect(row?.instanceId).toBe("install-1");
    expect(row?.virtualKeyId).toBeNull();
  });

  /** @scenario "Reissuing a license" */
  it("signs a replacement that points at the license it replaces", async () => {
    const { registry, repository } = harness();
    const { license } = await registry.issue(issueInput());

    const reissued = await registry.reissue({
      id: license.id,
      maxMembers: 80,
      expiresAt: Temporal.Instant.from("2028-01-01T00:00:00.000Z"),
      operatorId: "operator-3",
    });

    expect(reissued.license.replacesId).toBe(license.id);
    expect(reissued.license.maxMembers).toBe(80);
    expect(reissued.license.hasPendingDelivery).toBe(true);
    // The replaced license stays valid until the install presents the new one.
    const replaced = await repository.findById(license.id);
    expect(replaced?.supersededAt).toBeNull();
  });

  /** @scenario "Resetting the instance binding" */
  it("clears the binding and makes every gateway resolve the license again", async () => {
    const { registry, repository, managedKeys } = harness();
    const { license } = await registry.issue(issueInput());
    await repository.update(license.id, {
      instanceId: "install-1",
      instanceBoundAt: NOW,
      virtualKeyId: "vk-live",
    });

    const reset = await registry.resetInstanceBinding({ id: license.id });

    expect(reset.instanceId).toBeNull();
    expect(reset.instanceBoundAt).toBeNull();
    expect(managedKeys.invalidated).toEqual(["vk-live"]);
    expect(managedKeys.licensed).toEqual([
      expect.objectContaining({ virtualKeyId: "vk-live", instanceId: null }),
    ]);
  });

  /** @scenario "Editing entitlements does not reissue the license" */
  it("switches a hosted service on without signing anything", async () => {
    const { registry } = harness();
    const { licenseKey, license } = await registry.issue(issueInput());

    const updated = await registry.updateTerms({
      id: license.id,
      operatorId: "operator-4",
      services: ["instant_evals"],
    });

    expect(updated.services).toEqual(["instant_evals"]);
    expect(updated.licenseId).toBe(license.licenseId);
    const { licenses } = await registry.list({ page: 0, pageSize: 10 });
    expect(licenses).toHaveLength(1);
    expect(licenseKey).not.toBe("");
  });

  it("tells the gateway what the license's managed key may now serve", async () => {
    const { registry, repository, managedKeys } = harness();
    const { license } = await registry.issue(issueInput());
    await repository.update(license.id, { virtualKeyId: "vk-live" });

    await registry.updateTerms({
      id: license.id,
      operatorId: "operator-4",
      services: ["instant_evals", "managed_models"],
    });

    expect(managedKeys.published).toEqual([
      { virtualKeyId: "vk-live", services: ["instant_evals", "managed_models"] },
    ]);
  });

  /** @scenario "A license past its term reads as expired" */
  it("reads a license past its term as expired without editing the row", async () => {
    const { registry, repository } = harness();
    const { license } = await registry.issue(issueInput());
    await repository.update(license.id, {
      expiresAt: Temporal.Instant.from("2025-01-01T00:00:00.000Z"),
    });

    const read = await registry.getById({ id: license.id });

    expect(read.status).toBe("expired");
    expect(read.revokedAt).toBeNull();
    expect(read.supersededAt).toBeNull();
  });

  it("refuses a seat change on a license that is no longer active", async () => {
    const { registry, repository } = harness();
    const { license } = await registry.issue(issueInput());
    await repository.update(license.id, { revokedAt: NOW });

    await expect(
      registry.changeSeats({ id: license.id, maxMembers: 80, operatorId: "operator-5" }),
    ).rejects.toBeInstanceOf(IssuedLicenseNotActiveError);
  });

  it("leaves billing only the seats a mid-term change added", async () => {
    const { registry } = harness();
    const { license } = await registry.issue(issueInput());

    const changed = await registry.changeSeats({
      id: license.id,
      maxMembers: 58,
      operatorId: "operator-6",
    });

    expect(changed.previousMaxMembers).toBe(50);
    expect(changed.billing).toBe("pending");
    await expect(registry.findSeatChanges({})).resolves.toMatchObject([
      { previousSeats: 50, seats: 58 },
    ]);
    expect(changed.license.expiresAt).toBe(TERM_END.toString());
  });
});

describe("raising the prepaid commit", () => {
  it("raises it on the customer's longest-running active license", async () => {
    const { registry, repository } = harness();
    const shorter = await registry.issue(
      issueInput({
        expiresAt: Temporal.Instant.from("2026-06-01T00:00:00.000Z"),
        terms: { commitUsdCents: 50_000 },
      }),
    );
    const longer = await registry.issue(
      issueInput({ email: "finance@example.com", terms: { commitUsdCents: 100_000 } }),
    );

    await registry.raiseCommit({
      organizationId: "org-acme",
      byUsdCents: 25_000,
      operatorId: "operator-1",
    });

    expect((await repository.findById(longer.license.id))?.commitUsdCents).toBe(125_000);
    expect((await repository.findById(shorter.license.id))?.commitUsdCents).toBe(50_000);
  });

  it("refuses by name where the customer holds no active license", async () => {
    const { registry } = harness();

    await expect(
      registry.raiseCommit({
        organizationId: "org-acme",
        byUsdCents: 25_000,
        operatorId: "operator-1",
      }),
    ).rejects.toBeInstanceOf(IssuedLicenseNotFoundError);
  });
});

describe("licenses another flow signed", () => {
  function purchased(): string {
    return LicenseGenerationService.create(NodeLicenseCryptographyService.create()).generate({
      organizationName: "ACME",
      email: "buyer@acme.test",
      planType: "GROWTH",
      maxMembers: 10,
      privateKey: TEST_PRIVATE_KEY,
      now: new Date("2026-01-01T00:00:00.000Z"),
    }).licenseKey;
  }

  it("records a purchased license without a customer organization", async () => {
    const { registry } = harness();

    const license = await registry.record({ licenseKey: purchased(), source: "PURCHASE" });

    expect(license).toMatchObject({
      organizationId: null,
      source: "PURCHASE",
      issuedById: null,
      maxMembers: 10,
    });
  });

  /** @scenario A purchased GROWTH licence is recorded with unlimited lite seats */
  it("records a purchased GROWTH license's unlimited lite seats as the flag", async () => {
    const { registry, repository } = harness();

    const license = await registry.record({ licenseKey: purchased(), source: "PURCHASE" });

    expect(license).toMatchObject({ maxMembersLite: null, liteSeatsUnlimited: true });
    expect(await repository.findById(license.id)).toMatchObject({
      maxMembersLite: null,
      liteSeatsUnlimited: true,
    });
  });

  /** @scenario A replacement for a licence with unlimited lite seats is signed unlimited */
  it("signs a replacement for an unlimited license with unlimited lite seats", async () => {
    const { registry, cryptography } = harness();
    const license = await registry.record({ licenseKey: purchased(), source: "PURCHASE" });

    const reissued = await registry.reissue({
      id: license.id,
      expiresAt: Temporal.Instant.from("2028-01-01T00:00:00.000Z"),
      operatorId: "operator-3",
    });

    expect(cryptography.parseLicenseKey(reissued.licenseKey)?.data.plan.maxMembersLite).toBe(
      UNLIMITED,
    );
    expect(reissued.license).toMatchObject({ maxMembersLite: null, liteSeatsUnlimited: true });
  });

  /** @scenario "A license minted by the command line script is recorded" */
  it("links a scripted license to its organization without calling it a self-hosted customer", async () => {
    const { registry, organizations } = harness();

    const license = await registry.record({
      licenseKey: purchased(),
      source: "SCRIPT",
      organizationId: "org-acme",
    });

    expect(license).toMatchObject({ organizationId: "org-acme", source: "SCRIPT" });
    expect(organizations.marked).toEqual([]);
  });

  /** @scenario "An operator links a recorded license to a customer organization" */
  it("links a recorded license and marks the organization a self-hosted customer", async () => {
    const { registry, organizations } = harness();
    const license = await registry.record({ licenseKey: purchased(), source: "PURCHASE" });

    const linked = await registry.linkToOrganization({
      id: license.id,
      organizationId: "org-acme",
      operatorId: "operator-7",
    });

    expect(linked.organizationId).toBe("org-acme");
    expect(organizations.marked).toEqual(["org-acme"]);
  });
});

describe("changing the seats of a running license", () => {
  /** @scenario "An operator changes the seats of a running license" */
  it("signs a replacement for the same term and records the seat change billing reads", async () => {
    const { registry, repository, cryptography } = harness();
    const { license } = await registry.issue(issueInput());

    const result = await registry.changeSeats({
      id: license.id,
      maxMembers: 58,
      operatorId: "operator-8",
    });

    expect(result.license).toMatchObject({
      maxMembers: 58,
      replacesId: license.id,
      expiresAt: TERM_END.toString(),
      hasPendingDelivery: true,
    });
    expect(cryptography.parseLicenseKey(result.licenseKey)?.data.plan.maxMembers).toBe(58);
    expect(result.billing).toBe("pending");
    expect((await repository.findById(result.license.id))?.seatsRaisedFrom).toBe(50);
    await expect(registry.findSeatChanges({ organizationId: "org-acme" })).resolves.toEqual([
      {
        licenseRowId: result.license.id,
        organizationId: "org-acme",
        previousSeats: 50,
        seats: 58,
        changedAt: NOW.toString(),
      },
    ]);
    await expect(registry.findSeatChanges({ organizationId: "org-other" })).resolves.toEqual([]);
  });

  /** @scenario "Seats raised on a license linked to no customer leave billing nothing to invoice" */
  it("signs a replacement for an unlinked license and records no seat change", async () => {
    const { registry, repository } = harness();
    const { license } = await registry.issue(issueInput());
    await repository.update(license.id, { organizationId: null });

    const result = await registry.changeSeats({
      id: license.id,
      maxMembers: 58,
      operatorId: "operator-8",
    });

    expect(result.license.maxMembers).toBe(58);
    expect(result.billing).toBe("nothing_to_invoice");
    await expect(registry.findSeatChanges({})).resolves.toEqual([]);
  });

  /** @scenario "Seats that went down are not credited back mid-term" */
  it("signs a replacement for fewer seats and records no seat change", async () => {
    const { registry } = harness();
    const { license } = await registry.issue(issueInput());

    const result = await registry.changeSeats({
      id: license.id,
      maxMembers: 40,
      operatorId: "operator-8",
    });

    expect(result.license.maxMembers).toBe(40);
    expect(result.billing).toBe("nothing_to_invoice");
    await expect(registry.findSeatChanges({})).resolves.toEqual([]);
  });

  it("refuses a second change on the license the first one replaced", async () => {
    const { registry } = harness();
    const { license } = await registry.issue(issueInput());
    await registry.changeSeats({ id: license.id, maxMembers: 58, operatorId: "operator-8" });

    await expect(
      registry.changeSeats({ id: license.id, maxMembers: 60, operatorId: "operator-8" }),
    ).rejects.toMatchObject({ code: "license_already_reissued" });
  });

  /** @scenario "Seats changed on a revoked license are refused" */
  it("refuses a revoked license and records no seat change", async () => {
    const { registry } = harness();
    const { license } = await registry.issue(issueInput());
    await registry.revoke({ id: license.id, operatorId: "operator-8", reason: "leaked" });

    await expect(
      registry.changeSeats({ id: license.id, maxMembers: 58, operatorId: "operator-8" }),
    ).rejects.toMatchObject({ code: "issued_license_not_active" });
    await expect(registry.findSeatChanges({})).resolves.toEqual([]);
  });
});

describe("the seats a connected customer holds", () => {
  /** @scenario "The seats a customer uses are read from the license that last synced" */
  it("reads the seats in use off the license that synced while its replacement waits", async () => {
    const { registry, repository } = harness();
    const { license } = await registry.issue(issueInput({ maxMembers: 25 }));
    await repository.update(license.id, {
      instanceId: "acme-prod",
      lastSyncAt: Temporal.Instant.from("2026-06-01T06:00:00.000Z"),
      reportedMembers: 8,
    });
    await registry.reissue({
      id: license.id,
      expiresAt: Temporal.Instant.from("2027-06-01T00:00:00.000Z"),
      operatorId: "operator-9",
    });

    await expect(registry.getConnectedSeats("org-acme")).resolves.toMatchObject({
      licensed: 25,
      reported: 8,
      lastSyncAt: "2026-06-01T06:00:00Z",
    });
  });

  it("reads nothing licensed and nothing reported for a customer with no license", async () => {
    const { registry } = harness();

    await expect(registry.getConnectedSeats("org-acme")).resolves.toEqual({
      licensed: 0,
      reported: null,
      lastSyncAt: null,
      managedVirtualKeyId: null,
    });
  });

  it("reports the seats as not known while the install has never synced", async () => {
    const { registry } = harness();
    await registry.issue(issueInput());

    await expect(registry.getConnectedSeats("org-acme")).resolves.toMatchObject({
      licensed: 50,
      reported: null,
      lastSyncAt: null,
    });
  });

  it("reads the longest-running active license once, not a reissue and its original together", async () => {
    const { registry, repository } = harness();
    const { license } = await registry.issue(issueInput());
    const synced = Temporal.Instant.from("2026-06-01T06:00:00.000Z");
    await repository.update(license.id, {
      lastSyncAt: synced,
      reportedMembers: 44,
      virtualKeyId: "vk-managed",
    });
    const { license: longer } = await registry.reissue({
      id: license.id,
      maxMembers: 60,
      expiresAt: Temporal.Instant.from("2027-06-01T00:00:00.000Z"),
      operatorId: "operator-9",
    });
    await repository.update(longer.id, {
      lastSyncAt: Temporal.Instant.from("2026-06-02T06:00:00.000Z"),
      reportedMembers: 47,
    });

    await expect(registry.getConnectedSeats("org-acme")).resolves.toEqual({
      licensed: 60,
      reported: 47,
      lastSyncAt: "2026-06-02T06:00:00Z",
      managedVirtualKeyId: "vk-managed",
    });
  });
});

describe("the chain a license belongs to", () => {
  /** @scenario "The chain of a license lists what it replaced and what replaces it" */
  it("lists every license of the chain, the newest first, from any of them", async () => {
    const { registry, repository } = harness();
    const { license: first } = await registry.issue(issueInput());
    const { license: second } = await registry.reissue({
      id: first.id,
      expiresAt: Temporal.Instant.from("2027-02-01T00:00:00.000Z"),
      operatorId: "operator-1",
    });
    await repository.update(first.id, { supersededAt: NOW });
    const { license: third } = await registry.reissue({
      id: second.id,
      expiresAt: Temporal.Instant.from("2027-03-01T00:00:00.000Z"),
      operatorId: "operator-1",
    });
    const unrelated = await registry.issue(issueInput());

    for (const id of [first.id, second.id, third.id]) {
      const { licenses } = await registry.getChain({ id });
      expect(licenses.map((license) => license.id)).toEqual([third.id, second.id, first.id]);
    }
    const alone = await registry.getChain({ id: unrelated.license.id });
    expect(alone.licenses.map((license) => license.id)).toEqual([unrelated.license.id]);
  });

  /** @scenario "The licenses list shows one row per reissue chain, the newest" */
  it("lists and counts an extended license once, as the replacement waiting for the install", async () => {
    const { registry } = harness();
    const { license: first } = await registry.issue(issueInput());
    const before = await registry.list({ page: 0, pageSize: 25 });
    const { license: replacement } = await registry.reissue({
      id: first.id,
      expiresAt: Temporal.Instant.from("2027-02-01T00:00:00.000Z"),
      operatorId: "operator-1",
    });

    const after = await registry.list({ page: 0, pageSize: 25 });

    expect(after.licenses.map((license) => license.id)).toEqual([replacement.id]);
    expect(after.total).toBe(1);
    expect(after.counts).toEqual(before.counts);
  });

  it("refuses a license that is not in the registry", async () => {
    const { registry } = harness();

    await expect(registry.getChain({ id: "missing" })).rejects.toMatchObject({
      code: "issued_license_not_found",
    });
  });
});

describe("registering a license signed before the registry existed", () => {
  /** @scenario "A license issued before the registry existed is registered by pasting it" */
  it("verifies the signature and reads the seats and term from the license", async () => {
    const { licenseKey } = await harness().registry.issue(issueInput({ maxMembers: 7 }));
    const { registry, organizations } = harness();

    const view = await registry.registerLegacy({
      licenseKey,
      organizationId: "org-acme",
      operatorId: "operator-2",
    });

    expect(view.organizationId).toBe("org-acme");
    expect(view.maxMembers).toBe(7);
    expect(view.status).toBe("active");
    expect(organizations.marked).toEqual(["org-acme"]);
  });

  /** @scenario "A pasted license with a bad signature is refused" */
  it("refuses a license edited after signing and writes nothing", async () => {
    const { licenseKey } = await harness().registry.issue(issueInput({ maxMembers: 7 }));
    const signed = JSON.parse(Buffer.from(licenseKey, "base64").toString("utf-8"));
    signed.data.plan.maxMembers = 5000;
    const edited = Buffer.from(JSON.stringify(signed)).toString("base64");
    const { registry, organizations } = harness();

    await expect(
      registry.registerLegacy({
        licenseKey: edited,
        organizationId: "org-acme",
        operatorId: "operator-2",
      }),
    ).rejects.toBeInstanceOf(LicenseKeyInvalidError);
    expect((await registry.list({ page: 0, pageSize: 10 })).licenses).toEqual([]);
    expect(organizations.marked).toEqual([]);
  });
});

describe("the commercial terms on a registry row", () => {
  /** @scenario "Commercial terms are set on the registry row" */
  it("records the seat rate, the commit and the overage terms", async () => {
    const { registry, repository } = harness();
    const { license } = await registry.issue(issueInput());

    await registry.updateTerms({
      id: license.id,
      operatorId: "operator-3",
      seatRateCents: 60_000,
      seatCurrency: "USD",
      commitUsdCents: 100_000,
      overageEnabled: true,
      overageMaxUsdCents: 50_000,
    });

    expect(await repository.findById(license.id)).toMatchObject({
      seatRateCents: 60_000,
      commitUsdCents: 100_000,
      overageEnabled: true,
      overageMaxUsdCents: 50_000,
    });
  });

  /** @scenario "An overage maximum without overage enabled is refused" */
  it("refuses a maximum while on-demand overage is off", async () => {
    const { registry, repository } = harness();
    const { license } = await registry.issue(issueInput());

    await expect(
      registry.updateTerms({
        id: license.id,
        operatorId: "operator-3",
        overageEnabled: false,
        overageMaxUsdCents: 50_000,
      }),
    ).rejects.toBeInstanceOf(LicenseOverageMaxRequiresOverageError);
    expect(await repository.findById(license.id)).toMatchObject({ overageEnabled: false });
  });
});

/** A signed licence the registry has not been told any organization for. */
function unlinkedLicenseKey(): string {
  return LicenseGenerationService.create(NodeLicenseCryptographyService.create()).generate({
    organizationName: "ACME",
    email: "buyer@acme.test",
    planType: "GROWTH",
    maxMembers: 10,
    privateKey: TEST_PRIVATE_KEY,
    now: new Date("2026-01-01T00:00:00.000Z"),
  }).licenseKey;
}

describe("recording that a customer's contract terms moved", () => {
  /** @scenario "Issuing, revoking, changing terms or linking a licence records contract_terms_changed" */
  it("records one fact for the licence's organization after each change", async () => {
    const { registry, contractBudgets } = harness();
    const { license } = await registry.issue(issueInput());
    expect(contractBudgets.synced).toEqual(["org-acme"]);

    await registry.updateTerms({ id: license.id, operatorId: "operator-2", commitUsdCents: 5_000 });
    expect(contractBudgets.synced).toEqual(["org-acme", "org-acme"]);

    await registry.revoke({ id: license.id, operatorId: "operator-3", reason: "contract ended" });
    expect(contractBudgets.synced).toEqual(["org-acme", "org-acme", "org-acme"]);
    expect(contractBudgets.operators).toEqual(["operator-1", "operator-2", "operator-3"]);
  });

  /** @scenario "Issuing, revoking, changing terms or linking a licence records contract_terms_changed" */
  it("records one for the organization a moved licence left, and one for the one it joined", async () => {
    const { registry, contractBudgets } = harness();
    const { license } = await registry.issue(issueInput());

    await registry.linkToOrganization({
      id: license.id,
      organizationId: "org-other",
      operatorId: "operator-4",
    });

    expect(contractBudgets.synced).toEqual(["org-acme", "org-acme", "org-other"]);
  });

  /** @scenario "Issuing, revoking, changing terms or linking a licence records contract_terms_changed" */
  it("records one when an unlinked licence is linked for the first time", async () => {
    const { registry, contractBudgets } = harness();
    const license = await registry.record({ licenseKey: unlinkedLicenseKey(), source: "PURCHASE" });

    await registry.linkToOrganization({
      id: license.id,
      organizationId: "org-acme",
      operatorId: "operator-4",
    });

    expect(contractBudgets.synced).toEqual(["org-acme"]);
  });

  /** @scenario "A licence linked to no organization records no contract_terms_changed fact" */
  it("records none for a licence no organization carries", async () => {
    const { registry, contractBudgets } = harness();
    const license = await registry.record({ licenseKey: unlinkedLicenseKey(), source: "PURCHASE" });

    await registry.updateTerms({ id: license.id, operatorId: "operator-2", commitUsdCents: 5_000 });
    await registry.revoke({ id: license.id, operatorId: "operator-2", reason: "contract ended" });

    expect(contractBudgets.synced).toEqual([]);
  });
});

describe("the Developer seats a license sells", () => {
  const signedDevelopers = (
    cryptography: NodeLicenseCryptographyService,
    licenseKey: string,
  ): number | undefined => cryptography.parseLicenseKey(licenseKey)?.data.plan.maxMembersDeveloper;

  /** @scenario An operator issues a licence with Developer seats */
  it("signs the Developer seats stated and records them on the row", async () => {
    const { registry, repository, cryptography } = harness();

    const { licenseKey, license } = await registry.issue(issueInput({ maxMembersDeveloper: 4 }));

    expect(signedDevelopers(cryptography, licenseKey)).toBe(4);
    expect(license.maxMembersDeveloper).toBe(4);
    expect((await repository.findById(license.id))?.maxMembersDeveloper).toBe(4);
  });

  /** @scenario A licence issued with no Developer seats, or 0, signs none and its row holds none */
  it.each([{ stated: undefined }, { stated: 0 }])(
    "signs no Developer seat field and records none when $stated are stated",
    async ({ stated }) => {
      const { registry, cryptography } = harness();

      const { licenseKey, license } = await registry.issue(
        issueInput(stated === undefined ? {} : { maxMembersDeveloper: stated }),
      );

      const plan = cryptography.parseLicenseKey(licenseKey)?.data.plan ?? {};
      expect("maxMembersDeveloper" in plan).toBe(false);
      expect(license.maxMembersDeveloper).toBeNull();
    },
  );

  /** @scenario A replacement keeps the Developer seats of the licence it replaces */
  it("keeps them on a reissue and a seat change that do not name them", async () => {
    const { registry, cryptography } = harness();
    const { license } = await registry.issue(issueInput({ maxMembersDeveloper: 4 }));

    const reissued = await registry.reissue({
      id: license.id,
      expiresAt: Temporal.Instant.from("2028-01-01T00:00:00.000Z"),
      operatorId: "operator-3",
    });
    const changed = await registry.changeSeats({
      id: reissued.license.id,
      maxMembers: 60,
      operatorId: "operator-3",
    });

    expect(signedDevelopers(cryptography, reissued.licenseKey)).toBe(4);
    expect(reissued.license.maxMembersDeveloper).toBe(4);
    expect(signedDevelopers(cryptography, changed.licenseKey)).toBe(4);
    expect(changed.license.maxMembersDeveloper).toBe(4);
  });

  /** @scenario A reissue that names Developer seats signs the new count */
  it.each([
    { stated: 7, signed: 7, stored: 7 },
    { stated: 0, signed: undefined, stored: null },
  ])("signs $signed when a reissue names $stated", async ({ stated, signed, stored }) => {
    const { registry, cryptography } = harness();
    const { license } = await registry.issue(issueInput({ maxMembersDeveloper: 4 }));

    const reissued = await registry.reissue({
      id: license.id,
      maxMembersDeveloper: stated,
      expiresAt: Temporal.Instant.from("2028-01-01T00:00:00.000Z"),
      operatorId: "operator-3",
    });

    expect(signedDevelopers(cryptography, reissued.licenseKey)).toBe(signed);
    expect(reissued.license.maxMembersDeveloper).toBe(stored);
  });
});

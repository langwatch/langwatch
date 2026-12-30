import { createHash } from "node:crypto";

import {
  LicenseGenerationService,
  NodeLicenseCryptographyService,
} from "@langwatch/enterprise-license-signing";
import { DEFAULT_MEMBERS_LITE, UNLIMITED_PLAN } from "@langwatch/enterprise-licensing-contract";
import { nowInstant, Temporal } from "@langwatch/time";
import { beforeEach, describe, expect, it } from "vitest";

import { type LicenseLogger, type LicenseUsage } from "../index.ts";
import { LicenseService, LicenseServiceConfiguration } from "../services/license.service.ts";
import {
  EXPIRED_LICENSE_KEY,
  MemoryLicenseStorage,
  RecordingLicenseRetention,
  TAMPERED_LICENSE_KEY,
  TEST_PRIVATE_KEY,
  TEST_PUBLIC_KEY,
  VALID_LICENSE_KEY,
} from "./testing.ts";

/** A freshly minted key, bound to one organization or to none. */
function mintLicenseKey(
  options: { organizationId?: string; connectServices?: string[] } = {},
): string {
  return LicenseGenerationService.create(NodeLicenseCryptographyService.create()).generate({
    ...(options.organizationId ? { organizationId: options.organizationId } : {}),
    ...(options.connectServices ? { connectServices: options.connectServices } : {}),
    organizationName: "Acme Corp",
    email: "buyer@acme.com",
    planType: "GROWTH",
    maxMembers: 5,
    privateKey: TEST_PRIVATE_KEY,
  }).licenseKey;
}

const ORGANIZATION_ID = "org_123";

class FixedLicenseUsage implements LicenseUsage {
  constructor(private readonly count: number | "unknown" | "unlimited") {}

  async getCurrentMonthCount(): Promise<number | "unknown" | "unlimited"> {
    return this.count;
  }
}

class RecordingLicenseLogger implements LicenseLogger {
  readonly errors: { fields: Record<string, unknown>; message: string }[] = [];

  error(fields: Record<string, unknown>, message: string): void {
    this.errors.push({ fields, message });
  }
}

describe("LicenseService", () => {
  let repository: MemoryLicenseStorage;
  let retention: RecordingLicenseRetention;
  let logger: RecordingLicenseLogger;
  let service: LicenseService;

  /** The same service, on a deployment an operator licensed with `LANGWATCH_LICENSE_KEY`. */
  function serviceWithInstanceKey(instanceLicenseKey: string): LicenseService {
    return LicenseService.create({
      repository,
      cryptography: NodeLicenseCryptographyService.create({ publicKey: TEST_PUBLIC_KEY }),
      logger,
      instanceLicenseKey,
    });
  }

  beforeEach(() => {
    repository = MemoryLicenseStorage.create({
      organizations: [ORGANIZATION_ID],
      memberCount: 3,
      membersLiteCount: 2,
    });
    retention = new RecordingLicenseRetention();
    logger = new RecordingLicenseLogger();
    service = LicenseService.create({
      repository,
      cryptography: NodeLicenseCryptographyService.create({
        publicKey: TEST_PUBLIC_KEY,
      }),
      usage: new FixedLicenseUsage(42),
      retention,
      logger,
      configuration: LicenseServiceConfiguration.create({
        now: () => Temporal.Instant.from("2026-01-02T03:04:05.000Z"),
        retention: { categories: ["traces", "scenarios"], defaultDays: 30 },
      }),
    });
  });

  it("uses the open-source baseline when no license is stored", async () => {
    await expect(service.getActivePlan(ORGANIZATION_ID)).resolves.toBe(UNLIMITED_PLAN);
  });

  /** @scenario "Inspect platform access for another feature" */
  it("lets a valid instance license satisfy platform access without listing organizations", async () => {
    const result = await serviceWithInstanceKey(VALID_LICENSE_KEY).inspectPlatformAccess();

    expect(result).toMatchObject({
      allowed: true,
      inspections: [{ source: "instance", valid: true }],
    });
    expect(repository.listCalls).toBe(0);
  });

  it("names the permitting licence by its hash alone, and nothing where no licence permits", async () => {
    const [digest] = await serviceWithInstanceKey(VALID_LICENSE_KEY).findPlatformLicenseDigests();

    expect(digest).toBe(`sha256:${createHash("sha256").update(VALID_LICENSE_KEY).digest("hex")}`);
    expect(digest).not.toContain(VALID_LICENSE_KEY);
    await expect(
      serviceWithInstanceKey(TAMPERED_LICENSE_KEY).findPlatformLicenseDigests(),
    ).resolves.toEqual([]);
  });

  /** @scenario "Inspect platform access for another feature" */
  it("scans organization licenses after an invalid instance candidate and accepts a signed expired license", async () => {
    repository.stored.set(ORGANIZATION_ID, {
      licenseKey: EXPIRED_LICENSE_KEY,
      expiresAt: Temporal.Instant.from("2000-01-01T00:00:00.000Z"),
      validatedAt: Temporal.Instant.from("1999-01-01T00:00:00.000Z"),
    });

    const result = await serviceWithInstanceKey(TAMPERED_LICENSE_KEY).inspectPlatformAccess();

    expect(result.allowed).toBe(true);
    expect(result.inspections).toEqual([
      expect.objectContaining({
        source: "instance",
        valid: false,
        reason: "invalid_signature",
      }),
      expect.objectContaining({
        source: "organization",
        organizationId: ORGANIZATION_ID,
        valid: true,
        expired: true,
      }),
    ]);
    expect(repository.listCalls).toBe(1);
  });

  /** @scenario "One organization's genuine license enables SSO for the whole deployment" */
  it("allows platform access when only the second scanned organization holds a genuine license", async () => {
    repository.organizations.add("org_other");
    repository.stored.set("org_other", {
      licenseKey: TAMPERED_LICENSE_KEY,
      expiresAt: Temporal.Instant.from("2030-01-01T00:00:00.000Z"),
      validatedAt: Temporal.Instant.from("2026-01-01T00:00:00.000Z"),
    });
    repository.stored.set(ORGANIZATION_ID, {
      licenseKey: VALID_LICENSE_KEY,
      expiresAt: Temporal.Instant.from("2030-01-01T00:00:00.000Z"),
      validatedAt: Temporal.Instant.from("2026-01-01T00:00:00.000Z"),
    });

    const result = await service.inspectPlatformAccess();

    expect(result.allowed).toBe(true);
  });

  /** @scenario "Activate a valid signed license" */
  it("stores a valid signed license before provisioning missing retention", async () => {
    retention.rules = [
      {
        scopeType: "ORGANIZATION",
        scopeId: ORGANIZATION_ID,
        category: "traces",
      },
    ];

    const result = await service.validateAndStoreLicense({
      organizationId: ORGANIZATION_ID,
      licenseKey: VALID_LICENSE_KEY,
    });

    expect(result.success).toBe(true);
    expect(repository.stored.get(ORGANIZATION_ID)).toMatchObject({
      licenseKey: VALID_LICENSE_KEY,
      validatedAt: Temporal.Instant.from("2026-01-02T03:04:05.000Z"),
    });
    expect(retention.written).toEqual([
      {
        organizationId: ORGANIZATION_ID,
        category: "scenarios",
        retentionDays: 30,
      },
    ]);
  });

  /** @scenario "Reject a license that was not signed by LangWatch" */
  it("rejects invalid licenses without writing", async () => {
    const result = await service.validateAndStoreLicense({
      organizationId: ORGANIZATION_ID,
      licenseKey: TAMPERED_LICENSE_KEY,
    });
    expect(result).toEqual({ success: false, error: "Invalid signature" });
    expect(repository.stored.size).toBe(0);
  });

  /** @scenario "A license activates only on the organization it was issued for" */
  it("refuses a license issued for another organization, and stores nothing", async () => {
    const result = await service.validateAndStoreLicense({
      organizationId: ORGANIZATION_ID,
      licenseKey: mintLicenseKey({ organizationId: "org_someone_else" }),
    });

    expect(result).toEqual({
      success: false,
      error: "License was issued for a different organization",
    });
    expect(repository.stored.size).toBe(0);
  });

  /** @scenario "Two syncs that race to store a delivered license leave the newer one" */
  it("stores a delivered license only while the organization holds the key the sync read", async () => {
    const newer = mintLicenseKey({ organizationId: ORGANIZATION_ID });
    await service.validateAndStoreLicense({ organizationId: ORGANIZATION_ID, licenseKey: newer });

    const result = await service.storeDeliveredLicense({
      organizationId: ORGANIZATION_ID,
      licenseKey: VALID_LICENSE_KEY,
      replacing: null,
    });

    expect(result).toEqual({ success: false, superseded: true });
    expect(repository.stored.get(ORGANIZATION_ID)?.licenseKey).toBe(newer);
  });

  describe("when platform single sign-on is asked about", () => {
    /** @scenario "One organization's genuine license enables SSO for the whole deployment" */
    it("answers licensed when any organization holds a genuine license, and scans once per process", async () => {
      repository.stored.set(ORGANIZATION_ID, {
        licenseKey: EXPIRED_LICENSE_KEY,
        expiresAt: Temporal.Instant.from("2000-01-01T00:00:00.000Z"),
        validatedAt: Temporal.Instant.from("1999-01-01T00:00:00.000Z"),
      });

      await expect(service.isPlatformSsoLicensed({ isSaas: false })).resolves.toBe(true);
      await expect(service.isPlatformSsoLicensed({ isSaas: false })).resolves.toBe(true);
      expect(repository.listCalls).toBe(1);
    });

    it("answers unlicensed where no organization holds a genuine license", async () => {
      repository.stored.set(ORGANIZATION_ID, {
        licenseKey: TAMPERED_LICENSE_KEY,
        expiresAt: Temporal.Instant.from("2030-01-01T00:00:00.000Z"),
        validatedAt: Temporal.Instant.from("2026-01-01T00:00:00.000Z"),
      });

      await expect(service.isPlatformSsoLicensed({ isSaas: false })).resolves.toBe(false);
    });

    /** @scenario "The license gate re-reads a deny after a minute" */
    it("keeps a deny for a minute, then reads a license another replica stored", async () => {
      let now = Temporal.Instant.from("2026-01-02T03:04:05.000Z");
      const clocked = LicenseService.create({
        repository,
        cryptography: NodeLicenseCryptographyService.create({ publicKey: TEST_PUBLIC_KEY }),
        logger,
        configuration: LicenseServiceConfiguration.create({ now: () => now }),
      });
      await expect(clocked.isPlatformSsoLicensed({ isSaas: false })).resolves.toBe(false);

      repository.stored.set(ORGANIZATION_ID, {
        licenseKey: VALID_LICENSE_KEY,
        expiresAt: Temporal.Instant.from("2030-01-01T00:00:00.000Z"),
        validatedAt: Temporal.Instant.from("2026-01-01T00:00:00.000Z"),
      });
      now = now.add({ seconds: 59 });
      await expect(clocked.isPlatformSsoLicensed({ isSaas: false })).resolves.toBe(false);
      expect(repository.listCalls).toBe(1);

      now = now.add({ seconds: 1 });
      await expect(clocked.isPlatformSsoLicensed({ isSaas: false })).resolves.toBe(true);
      expect(repository.listCalls).toBe(2);
    });

    /** @scenario "A licence store that does not answer denies federation within the gate's timeout" */
    it("denies once the timeout passes, then keeps the stuck scan's answer", async () => {
      let release: () => void = () => {};
      const answered = new Promise<void>((resolve) => {
        release = resolve;
      });
      const listed = repository.findOrganizationsWithLicense.bind(repository);
      repository.findOrganizationsWithLicense = async () => {
        await answered;
        return listed();
      };
      repository.stored.set(ORGANIZATION_ID, {
        licenseKey: VALID_LICENSE_KEY,
        expiresAt: Temporal.Instant.from("2030-01-01T00:00:00.000Z"),
        validatedAt: Temporal.Instant.from("2026-01-01T00:00:00.000Z"),
      });
      const stuck = LicenseService.create({
        repository,
        cryptography: NodeLicenseCryptographyService.create({ publicKey: TEST_PUBLIC_KEY }),
        logger,
        configuration: LicenseServiceConfiguration.create({ ssoGateTimeoutMs: 20 }),
      });

      await expect(stuck.isPlatformSsoLicensed({ isSaas: false })).resolves.toBe(false);
      expect(logger.errors).toHaveLength(1);

      release();
      await expect(stuck.isPlatformSsoLicensed({ isSaas: false })).resolves.toBe(true);
      expect(repository.listCalls).toBe(1);
    });

    it("throws while the store does not answer, where a rule must not read a deny", async () => {
      let release: () => void = () => {};
      const answered = new Promise<void>((resolve) => {
        release = resolve;
      });
      const listed = repository.findOrganizationsWithLicense.bind(repository);
      repository.findOrganizationsWithLicense = async () => {
        await answered;
        return listed();
      };
      repository.stored.set(ORGANIZATION_ID, {
        licenseKey: VALID_LICENSE_KEY,
        expiresAt: Temporal.Instant.from("2030-01-01T00:00:00.000Z"),
        validatedAt: Temporal.Instant.from("2026-01-01T00:00:00.000Z"),
      });
      const stuck = LicenseService.create({
        repository,
        cryptography: NodeLicenseCryptographyService.create({ publicKey: TEST_PUBLIC_KEY }),
        logger,
        configuration: LicenseServiceConfiguration.create({ ssoGateTimeoutMs: 20 }),
      });

      await expect(stuck.getPlatformSsoLicence({ isSaas: false })).rejects.toThrow("exceeded 20ms");

      release();
      await expect(stuck.getPlatformSsoLicence({ isSaas: false })).resolves.toBe("licensed");
      await expect(service.getPlatformSsoLicence({ isSaas: true })).resolves.toBe("licensed");
    });

    it("reads a license this process stored at once, and keeps an allow", async () => {
      await expect(service.isPlatformSsoLicensed({ isSaas: false })).resolves.toBe(false);
      await expect(service.getPlatformSsoLicence({ isSaas: false })).resolves.toBe("unlicensed");

      await service.validateAndStoreLicense({
        organizationId: ORGANIZATION_ID,
        licenseKey: VALID_LICENSE_KEY,
      });
      await expect(service.isPlatformSsoLicensed({ isSaas: false })).resolves.toBe(true);

      await service.removeLicense(ORGANIZATION_ID);
      await expect(service.isPlatformSsoLicensed({ isSaas: false })).resolves.toBe(true);
      expect(repository.listCalls).toBe(2);
    });

    it("counts the deployment's own instance license without scanning", async () => {
      await expect(
        serviceWithInstanceKey(VALID_LICENSE_KEY).isPlatformSsoLicensed({ isSaas: false }),
      ).resolves.toBe(true);
      expect(repository.listCalls).toBe(0);
    });

    it("answers licensed on LangWatch Cloud without scanning", async () => {
      await expect(service.isPlatformSsoLicensed({ isSaas: true })).resolves.toBe(true);
      expect(repository.listCalls).toBe(0);
    });

    /** @scenario "The SSO scan before the license table exists logs no error" */
    it("denies without an error while the license table does not exist yet", async () => {
      repository.findOrganizationsWithLicense = async () => {
        throw Object.assign(new Error("table `OrganizationLicense` does not exist"), {
          code: "P2021",
        });
      };

      await expect(service.isPlatformSsoLicensed({ isSaas: false })).resolves.toBe(false);
      expect(logger.errors).toEqual([]);
    });

    it("denies while the scan fails, and scans again on the next ask", async () => {
      const findOrganizationsWithLicense = repository.findOrganizationsWithLicense.bind(repository);
      let failing = true;
      repository.findOrganizationsWithLicense = async () => {
        if (failing) throw new Error("database unreachable");
        return findOrganizationsWithLicense();
      };
      repository.stored.set(ORGANIZATION_ID, {
        licenseKey: VALID_LICENSE_KEY,
        expiresAt: Temporal.Instant.from("2030-01-01T00:00:00.000Z"),
        validatedAt: Temporal.Instant.from("2026-01-01T00:00:00.000Z"),
      });

      await expect(service.isPlatformSsoLicensed({ isSaas: false })).resolves.toBe(false);
      failing = false;
      await expect(service.isPlatformSsoLicensed({ isSaas: false })).resolves.toBe(true);
    });
  });

  /** @scenario "A license activates only on the organization it was issued for" */
  it("activates a license issued for this organization", async () => {
    const result = await service.validateAndStoreLicense({
      organizationId: ORGANIZATION_ID,
      licenseKey: mintLicenseKey({ organizationId: ORGANIZATION_ID }),
    });

    expect(result.success).toBe(true);
    expect(repository.stored.has(ORGANIZATION_ID)).toBe(true);
  });

  /** @scenario "A license minted before the binding existed keeps working" */
  it("still activates a license minted before keys carried an organization", async () => {
    const result = await service.validateAndStoreLicense({
      organizationId: ORGANIZATION_ID,
      licenseKey: mintLicenseKey(),
    });

    expect(result.success).toBe(true);
  });

  /** @scenario "A license activates only on the organization it was issued for" */
  it("does not read a stored license as platform access for another organization", async () => {
    repository.stored.set(ORGANIZATION_ID, {
      licenseKey: mintLicenseKey({ organizationId: "org_someone_else" }),
      expiresAt: Temporal.Instant.from("2030-01-01T00:00:00.000Z"),
      validatedAt: Temporal.Instant.from("2026-01-01T00:00:00.000Z"),
    });

    const result = await service.inspectPlatformAccess();

    expect(result.allowed).toBe(false);
    expect(result.inspections).toEqual([
      expect.objectContaining({
        source: "organization",
        organizationId: ORGANIZATION_ID,
        valid: false,
        reason: "organization_mismatch",
      }),
    ]);
  });

  it("raises a handled not-found error for an unknown organization", async () => {
    await expect(
      service.validateAndStoreLicense({
        organizationId: "missing",
        licenseKey: VALID_LICENSE_KEY,
      }),
    ).rejects.toMatchObject({ code: "organization_not_found" });
  });

  it("lets a lapsed license step aside on Cloud but preserves its self-hosted plan", async () => {
    repository.stored.set(ORGANIZATION_ID, {
      licenseKey: EXPIRED_LICENSE_KEY,
      expiresAt: Temporal.Instant.fromEpochMilliseconds(0),
      validatedAt: Temporal.Instant.fromEpochMilliseconds(0),
    });

    await expect(service.getActivePlan(ORGANIZATION_ID)).resolves.toBe(UNLIMITED_PLAN);
    await expect(service.getSelfHostedPlan(ORGANIZATION_ID)).resolves.toMatchObject({
      type: "PRO",
      maxMembers: 5,
      free: false,
    });
  });

  it("reads a license naming a hosted service as connected, and an offline one as not", async () => {
    const store = (licenseKey: string) =>
      repository.stored.set(ORGANIZATION_ID, {
        licenseKey,
        expiresAt: Temporal.Instant.fromEpochMilliseconds(0),
        validatedAt: Temporal.Instant.fromEpochMilliseconds(0),
      });

    store(mintLicenseKey({ connectServices: ["instant_evals"] }));
    await expect(service.getLicenseStatus(ORGANIZATION_ID)).resolves.toMatchObject({
      valid: true,
      connected: true,
    });

    store(mintLicenseKey());
    await expect(service.getLicenseStatus(ORGANIZATION_ID)).resolves.toMatchObject({
      valid: true,
      connected: false,
    });
  });

  /** @scenario "A license that states no Lite limit shows the one Lite seat it enforces" */
  it("reports the default Lite seat limit for a license that states none", async () => {
    const cryptography = NodeLicenseCryptographyService.create({ publicKey: TEST_PUBLIC_KEY });
    const minted = cryptography.parseLicenseKey(mintLicenseKey());
    if (!minted) throw new Error("the minted key parses");
    const { maxMembersLite: _stated, ...planWithoutLite } = minted.data.plan;
    const unstated = { ...minted.data, plan: planWithoutLite };
    repository.stored.set(ORGANIZATION_ID, {
      licenseKey: cryptography.encodeLicenseKey(
        cryptography.signLicense(unstated, TEST_PRIVATE_KEY),
      ),
      expiresAt: Temporal.Instant.fromEpochMilliseconds(0),
      validatedAt: Temporal.Instant.fromEpochMilliseconds(0),
    });

    await expect(service.getLicenseStatus(ORGANIZATION_ID)).resolves.toMatchObject({
      valid: true,
      currentMembersLite: 2,
      maxMembersLite: DEFAULT_MEMBERS_LITE,
    });
  });

  it("reports usage and distinguishes a genuine lapse from a forged one", async () => {
    repository.stored.set(ORGANIZATION_ID, {
      licenseKey: EXPIRED_LICENSE_KEY,
      expiresAt: Temporal.Instant.fromEpochMilliseconds(0),
      validatedAt: Temporal.Instant.fromEpochMilliseconds(0),
    });

    await expect(service.getLicenseStatus(ORGANIZATION_ID)).resolves.toMatchObject({
      hasLicense: true,
      valid: false,
      expired: true,
      currentMembers: 3,
      currentMembersLite: 2,
      currentMessagesPerMonth: 42,
    });
  });

  it("keeps activation successful when best-effort retention fails", async () => {
    retention.failListing = true;

    await expect(
      service.validateAndStoreLicense({
        organizationId: ORGANIZATION_ID,
        licenseKey: VALID_LICENSE_KEY,
      }),
    ).resolves.toMatchObject({ success: true });
    expect(repository.stored.has(ORGANIZATION_ID)).toBe(true);
    expect(logger.errors).toHaveLength(1);
  });

  it("removes a license idempotently", async () => {
    repository.stored.set(ORGANIZATION_ID, {
      licenseKey: VALID_LICENSE_KEY,
      expiresAt: nowInstant(),
      validatedAt: nowInstant(),
    });

    await expect(service.removeLicense(ORGANIZATION_ID)).resolves.toEqual({
      removed: true,
    });
    await expect(service.removeLicense(ORGANIZATION_ID)).resolves.toEqual({
      removed: true,
    });
  });
});

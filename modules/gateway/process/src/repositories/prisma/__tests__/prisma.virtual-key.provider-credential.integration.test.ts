/**
 * @vitest-environment node
 * Real Postgres: a virtual key's own provider credential rests sealed in its row, every read of the
 * key shows only the summary, and only the bundle read opens the secret.
 * @see modules/gateway/specs/gateway-virtual-key-provider-credential.feature
 */
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createGatewayTestPrismaConnection } from "../../../app/__tests__/gateway-prisma.fixture.ts";
import {
  PrismaGatewayVirtualKeyRepository,
  ProviderCredentialCipherMissingError,
} from "../prisma.virtual-key.repository.ts";

const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const connection = databaseUrl ? createGatewayTestPrismaConnection(databaseUrl) : null;
const prisma = connection?.client as PrismaClient;

const ns = nanoid(8);
const ORG = `org-vkcred-${ns}`;
const USER_ID = `usr-vkcred-${ns}`;
const KEY_ID = `vk-vkcred-${ns}`;
const SECRET = `sk-ant-sealed-${ns}`;

/** A reversible stand-in for the deployment cipher: what it seals never reads as the plaintext. */
const cipher = {
  encrypt: (plaintext: string) => `sealed:${Buffer.from(plaintext).toString("base64")}`,
  decrypt: (ciphertext: string) =>
    Buffer.from(ciphertext.replace(/^sealed:/, ""), "base64").toString("utf8"),
};

describe.skipIf(!databaseUrl)("a virtual key's own provider credential in Postgres", () => {
  const repository = () => PrismaGatewayVirtualKeyRepository.create(prisma, cipher);

  beforeAll(async () => {
    await prisma.organization.create({ data: { id: ORG, name: ORG, slug: ORG } });
    await prisma.user.create({ data: { id: USER_ID, email: `${ns}@vkcred.local`, name: "Ops" } });
    await repository().create({
      id: KEY_ID,
      organizationId: ORG,
      name: "customer agent",
      hashedSecret: `hash-${KEY_ID}`,
      displayPrefix: "vk-lw-vkcred",
      config: {},
      createdById: USER_ID,
      scopes: [{ scopeType: "ORGANIZATION", scopeId: ORG }],
      providerCredential: {
        kind: "anthropic",
        provider: "anthropic",
        baseUrl: null,
        models: ["claude-sonnet-4-5"],
        customKeys: { ANTHROPIC_API_KEY: SECRET },
      },
    });
  });

  afterAll(async () => {
    await prisma.virtualKeyScope.deleteMany({ where: { virtualKeyId: KEY_ID } });
    await prisma.virtualKey.deleteMany({ where: { id: KEY_ID } });
    await prisma.user.deleteMany({ where: { id: USER_ID } });
    await prisma.organization.deleteMany({ where: { id: ORG } });
    await connection?.closeOnce();
  });

  /** @scenario The stored credential is sealed with the deployment's credentials cipher */
  it("stores no secret in clear, reads only the summary and opens the secret for the bundle alone", async () => {
    const stored = await prisma.virtualKey.findUnique({
      where: { id: KEY_ID },
      select: { providerCredential: true },
    });
    const read = await repository().findById({ id: KEY_ID, organizationId: ORG });
    const listed = await repository().findAllInOrganization(ORG);
    const opened = await repository().findProviderCredentialKeys({
      id: KEY_ID,
      organizationId: ORG,
    });
    const fromOtherOrganization = await repository().findProviderCredentialKeys({
      id: KEY_ID,
      organizationId: `${ORG}-other`,
    });

    expect(JSON.stringify(stored)).not.toContain(SECRET);
    expect(stored?.providerCredential).toMatchObject({ kind: "anthropic", provider: "anthropic" });
    expect(read?.providerCredential).toMatchObject({
      kind: "anthropic",
      baseUrl: null,
      models: ["claude-sonnet-4-5"],
    });
    expect(
      JSON.stringify(read, (_k, v) => (typeof v === "bigint" ? v.toString() : v)),
    ).not.toContain("sealed:");
    expect(
      JSON.stringify(listed, (_k, v) => (typeof v === "bigint" ? v.toString() : v)),
    ).not.toContain("sealed:");
    expect(opened?.customKeys).toEqual({ ANTHROPIC_API_KEY: SECRET });
    expect(fromOtherOrganization).toBeNull();
  });

  /** @scenario A credential that will not open dispatches to nothing */
  it("opens nothing when the seal will not decrypt or no cipher is wired", async () => {
    const refusingCipher = {
      encrypt: cipher.encrypt,
      decrypt: () => {
        throw new Error("rotated without _PREVIOUS");
      },
    };

    const withWrongCipher = await PrismaGatewayVirtualKeyRepository.create(
      prisma,
      refusingCipher,
    ).findProviderCredentialKeys({ id: KEY_ID, organizationId: ORG });
    const withoutCipher = await PrismaGatewayVirtualKeyRepository.create(
      prisma,
    ).findProviderCredentialKeys({ id: KEY_ID, organizationId: ORG });

    expect(withWrongCipher).toBeNull();
    expect(withoutCipher).toBeNull();
  });

  /** @scenario Replacing or clearing the stored credential rewrites the sealed column */
  it("re-seals on replace and empties the column on clear", async () => {
    const replacedSecret = `sk-ant-replaced-${ns}`;
    const existing = await repository().findById({ id: KEY_ID, organizationId: ORG });
    const update = (
      providerCredential: Parameters<
        ReturnType<typeof repository>["update"]
      >[0]["providerCredential"],
    ) =>
      repository().update({
        id: KEY_ID,
        organizationId: ORG,
        name: "customer agent",
        description: null,
        config: {},
        traceProjectId: existing?.traceProjectId ?? "",
        routingMode: "NONE",
        providerCredential,
      });

    const replaced = await update({
      kind: "openai-compatible",
      provider: "custom",
      baseUrl: "https://llm.acme.example/v1",
      models: null,
      customKeys: {
        CUSTOM_BASE_URL: "https://llm.acme.example/v1",
        CUSTOM_API_KEY: replacedSecret,
      },
    });
    const storedAfterReplace = await prisma.virtualKey.findUnique({
      where: { id: KEY_ID },
      select: { providerCredential: true },
    });
    const openedAfterReplace = await repository().findProviderCredentialKeys({
      id: KEY_ID,
      organizationId: ORG,
    });
    const cleared = await update(null);
    const nullRows = await prisma.$queryRaw<{ isNull: boolean }[]>`
      SELECT "providerCredential" IS NULL AS "isNull" FROM "VirtualKey" WHERE id = ${KEY_ID}`;
    const isNull = nullRows[0]?.isNull;
    const openedAfterClear = await repository().findProviderCredentialKeys({
      id: KEY_ID,
      organizationId: ORG,
    });

    expect(replaced.providerCredential).toMatchObject({
      kind: "openai-compatible",
      baseUrl: "https://llm.acme.example/v1",
    });
    expect(JSON.stringify(storedAfterReplace)).not.toContain(replacedSecret);
    expect(JSON.stringify(storedAfterReplace)).not.toContain(SECRET);
    expect(openedAfterReplace?.customKeys).toEqual({
      CUSTOM_BASE_URL: "https://llm.acme.example/v1",
      CUSTOM_API_KEY: replacedSecret,
    });
    expect(cleared.providerCredential).toBeNull();
    expect(cleared.hasProviderCredential).toBe(false);
    expect(isNull).toBe(true);
    expect(openedAfterClear).toBeNull();
  });

  /** @scenario Revoking a key deletes its credential */
  /** @scenario Revoking again deletes a credential an earlier revoke left behind */
  it("empties the column on revoke, and clears a left one without touching the revocation", async () => {
    const key = { id: `vk-vkcred-revoke-${ns}`, organizationId: ORG };
    const credential = {
      kind: "anthropic" as const,
      provider: "anthropic",
      baseUrl: null,
      models: null,
      customKeys: { ANTHROPIC_API_KEY: SECRET },
    };
    await repository().create({
      ...key,
      name: "revoked agent",
      hashedSecret: `hash-${key.id}`,
      displayPrefix: "vk-lw-revoke",
      config: {},
      createdById: USER_ID,
      scopes: [{ scopeType: "ORGANIZATION", scopeId: ORG }],
      providerCredential: credential,
    });
    const columnIsNull = async () => {
      const rows = await prisma.$queryRaw<{ isNull: boolean }[]>`
        SELECT "providerCredential" IS NULL AS "isNull" FROM "VirtualKey" WHERE id = ${key.id}`;
      return rows[0]?.isNull;
    };

    const revoked = await repository().revoke({ ...key, revokedById: USER_ID });
    const emptyAfterRevoke = await columnIsNull();
    await repository().update({
      ...key,
      name: "revoked agent",
      description: null,
      config: {},
      traceProjectId: revoked.traceProjectId ?? "",
      routingMode: "NONE",
      providerCredential: credential,
    });
    const emptyWhileLeft = await columnIsNull();
    const cleared = await repository().clearProviderCredential(key);

    expect(revoked).toMatchObject({ status: "REVOKED", hasProviderCredential: false });
    expect(emptyAfterRevoke).toBe(true);
    expect(emptyWhileLeft).toBe(false);
    expect(cleared).toMatchObject({ status: "REVOKED", hasProviderCredential: false });
    expect(cleared.revokedAt?.toString()).toBe(revoked.revokedAt?.toString());
    expect(await columnIsNull()).toBe(true);
    await prisma.virtualKeyScope.deleteMany({ where: { virtualKeyId: key.id } });
    await prisma.virtualKey.deleteMany({ where: { id: key.id } });
  });

  it("refuses to write a credential when no cipher is wired, and stores no key", async () => {
    const unsealedKeyId = `vk-vkcred-nocipher-${ns}`;

    const write = PrismaGatewayVirtualKeyRepository.create(prisma).create({
      id: unsealedKeyId,
      organizationId: ORG,
      name: "no cipher",
      hashedSecret: `hash-${unsealedKeyId}`,
      displayPrefix: "vk-lw-nocipher",
      config: {},
      createdById: USER_ID,
      scopes: [{ scopeType: "ORGANIZATION", scopeId: ORG }],
      providerCredential: {
        kind: "anthropic",
        provider: "anthropic",
        baseUrl: null,
        models: null,
        customKeys: { ANTHROPIC_API_KEY: SECRET },
      },
    });

    await expect(write).rejects.toBeInstanceOf(ProviderCredentialCipherMissingError);
    expect(await prisma.virtualKey.findUnique({ where: { id: unsealedKeyId } })).toBeNull();
  });
});

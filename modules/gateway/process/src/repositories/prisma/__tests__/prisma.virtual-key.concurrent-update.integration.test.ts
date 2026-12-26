/**
 * @vitest-environment node
 * Real Postgres: of two updates that name one revision, the row lock lets a single one through.
 * @see modules/gateway/specs/gateway-virtual-key-concurrent-edits.feature
 */
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createGatewayTestPrismaConnection } from "../../../app/__tests__/gateway-prisma.fixture.ts";
import { PrismaGatewayVirtualKeyRepository } from "../prisma.virtual-key.repository.ts";

const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const connection = databaseUrl ? createGatewayTestPrismaConnection(databaseUrl) : null;
const prisma = connection?.client as PrismaClient;

const ns = nanoid(8);
const ORG = `org-vkrace-${ns}`;
const USER_ID = `usr-vkrace-${ns}`;
const KEY_ID = `vk-vkrace-${ns}`;

describe.skipIf(!databaseUrl)("two updates of one virtual key in Postgres", () => {
  const repository = () => PrismaGatewayVirtualKeyRepository.create(prisma);
  const readKey = async () => (await repository().findById({ id: KEY_ID, organizationId: ORG }))!;
  const update = (input: { name: string; seenRevision?: string; organizationId?: string }) =>
    repository().update({
      id: KEY_ID,
      organizationId: ORG,
      description: null,
      config: {},
      traceProjectId: `proj-vkrace-${ns}`,
      routingMode: "FALLBACK_ALL",
      ...input,
    });

  beforeAll(async () => {
    await prisma.organization.create({ data: { id: ORG, name: ORG, slug: ORG } });
    await prisma.user.create({ data: { id: USER_ID, email: `${ns}@vkrace.local`, name: "Ops" } });
    await repository().create({
      id: KEY_ID,
      organizationId: ORG,
      name: "support agent",
      hashedSecret: `hash-${KEY_ID}`,
      displayPrefix: "vk-lw-vkrace",
      config: {},
      createdById: USER_ID,
      scopes: [{ scopeType: "ORGANIZATION", scopeId: ORG }],
    });
  });

  afterAll(async () => {
    await prisma.virtualKeyScope.deleteMany({ where: { virtualKeyId: KEY_ID } });
    await prisma.virtualKey.deleteMany({ where: { id: KEY_ID } });
    await prisma.user.deleteMany({ where: { id: USER_ID } });
    await prisma.organization.deleteMany({ where: { id: ORG } });
    await connection?.closeOnce();
  });

  /** @scenario "Two updates saved at the same moment leave one refused" */
  it("saves one and refuses the other when both name the same revision", async () => {
    const before = await readKey();
    const seenRevision = before.revision.toString();

    const results = await Promise.allSettled([
      update({ name: "first", seenRevision }),
      update({ name: "second", seenRevision }),
    ]);

    expect(results.map(({ status }) => status).toSorted()).toEqual(["fulfilled", "rejected"]);
    expect(results.find(({ status }) => status === "rejected")).toMatchObject({
      reason: { code: "virtual_key_changed" },
    });
    expect((await readKey()).revision).toBe(before.revision + 1n);
  });

  it("refuses a revision named for another organization's key", async () => {
    const { revision } = await readKey();

    await expect(
      update({ name: "theirs", seenRevision: revision.toString(), organizationId: "org-other" }),
    ).rejects.toMatchObject({ code: "virtual_key_changed" });
  });

  it("saves both when neither names a revision", async () => {
    const { revision } = await readKey();

    await Promise.all([update({ name: "first" }), update({ name: "second" })]);

    expect((await readKey()).revision).toBe(revision + 2n);
  });
});

/**
 * @vitest-environment node
 * @see modules/api-key/specs/signing-keys.feature
 * A rotation parked on another write's row lock re-reads the row and replaces nothing.
 */
import { randomUUID } from "node:crypto";

import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import type { Prisma } from "@langwatch/prisma-client/generated";
import { raceOnOneRow } from "@langwatch/test-harness/row-lock-race";
import { nowInstant, toDate } from "@langwatch/time";
import { afterAll, describe, expect, it } from "vitest";

import { PrismaSigningKeyRepository } from "../prisma.signing-key.repository.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;

describe.skipIf(!DB_URL)("signing key rotation on Postgres", () => {
  const ns = `signing-key-race-${randomUUID().slice(0, 8)}`;
  const address = { organizationId: `${ns}-org`, projectId: `${ns}-project` };
  const connection = PrismaConnectionService.create({
    guard: PrismaTenancyGuardService.create(),
    logger: createLogger("langwatch:api-key:test:signing-key-race"),
  }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL ?? "", log: ["error"] }));
  const prisma = connection.client;
  const cipher = { encrypt: (value: string) => value, decrypt: (value: string) => value };
  const keysOn = (database: Prisma.TransactionClient) =>
    PrismaSigningKeyRepository.create({ prisma: database, cipher });

  const seed = async () => {
    const id = `${ns}-${randomUUID()}`;
    await keysOn(prisma).create({
      id,
      ...address,
      name: "Production",
      publicId: id,
      secret: "test-secret",
      createdByUserId: "user-ana",
    });
    return id;
  };
  const rotate =
    (id: string, rotatedAt = nowInstant()) =>
    (tx: Prisma.TransactionClient) =>
      keysOn(tx).markRotated({
        id,
        ...address,
        rotatedAt,
        verifiesUntil: rotatedAt.add({ hours: 24 }),
      });

  afterAll(async () => {
    try {
      await prisma.signingKey.deleteMany({ where: address });
    } finally {
      await connection.closeOnce();
    }
  });

  /** @scenario "A signing key rotated twice at the same moment is replaced once" */
  it("rotates the key for one caller and refuses the one that waited on it", async () => {
    const id = await seed();
    const firstAt = nowInstant();

    const rotations = await raceOnOneRow({
      prisma,
      table: "SigningKey",
      first: rotate(id, firstAt),
      second: rotate(id, firstAt.add({ hours: 1 })),
    });

    expect(rotations).toEqual({ first: true, second: false });
    const row = await prisma.signingKey.findFirstOrThrow({ where: { id, ...address } });
    expect(row).toMatchObject({
      rotatedAt: toDate(firstAt),
      verifiesUntil: toDate(firstAt.add({ hours: 24 })),
    });
  });

  /** @scenario "A signing key revoked at the moment it is rotated stays revoked" */
  it("refuses a rotation that waited on the key's revocation", async () => {
    const id = await seed();

    const answers = await raceOnOneRow<unknown>({
      prisma,
      table: "SigningKey",
      first: (tx) => keysOn(tx).revoke({ id, ...address, revokedAt: nowInstant() }),
      second: rotate(id),
    });

    expect(answers.second).toBe(false);
    const row = await prisma.signingKey.findFirstOrThrow({ where: { id, ...address } });
    expect(row).toMatchObject({
      revokedAt: expect.any(Date),
      rotatedAt: null,
      verifiesUntil: null,
    });
  });
});

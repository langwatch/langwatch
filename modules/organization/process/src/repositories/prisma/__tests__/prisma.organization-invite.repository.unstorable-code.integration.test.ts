/**
 * @vitest-environment node
 * @see modules/organization/specs/invitations.feature
 * Postgres's own refusal of a code it cannot hold, as every api boundary maps it.
 */
import { promoteStoreFailure } from "@langwatch/api";
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import { afterAll, describe, expect, it } from "vitest";

import { PrismaOrganizationInviteRepository } from "../prisma.organization-invite.repository.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;

describe.skipIf(!DB_URL)("reading an invitation by its code on Postgres", () => {
  const connection = PrismaConnectionService.create({
    guard: PrismaTenancyGuardService.create(),
    logger: createLogger("langwatch:organization:test:invite-unstorable-code"),
  }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL ?? "", log: [] }));
  const invites = PrismaOrganizationInviteRepository.create({ database: connection.client });

  afterAll(async () => {
    await connection.client.$disconnect();
  });

  /** @scenario "An invitation link whose code the store cannot hold is refused as invalid" */
  it.each(["\0", "code\0"])("refuses %j as a validation failure", async (inviteCode) => {
    const failure = await invites
      .getInviteLandingByCode({ inviteCode })
      .catch((raised: unknown) => raised);

    expect(promoteStoreFailure(failure)).toMatchObject({
      code: "validation_error",
      httpStatus: 422,
    });
  });
});

// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * @vitest-environment node
 *
 * The marks of sends not made for a held sign-up. @see enterprise/modules/nurturing/specs/nurturing.feature
 */
import { describe, expect, it } from "vitest";

import { MemoryNurturingRepositories } from "../../repositories/memory/memory.nurturing.repositories.ts";
import { NurturingHeldBackService } from "../nurturing-held-back.service.ts";

const send = { kind: "signed_up" as const, userId: "user-1", organizationId: "org-1" };

describe("NurturingHeldBackService.isMarked()", () => {
  /** @scenario Reading a mark writes nothing */
  it("reads a mark without taking or releasing a claim", async () => {
    const { claims } = MemoryNurturingRepositories.create();
    const heldBack = NurturingHeldBackService.create(claims);
    await heldBack.mark(send);
    const other = { ...send, organizationId: "org-2" };

    await expect(heldBack.isMarked(send)).resolves.toBe(true);
    await expect(heldBack.isMarked(other)).resolves.toBe(false);

    await expect(heldBack.isMarked(send)).resolves.toBe(true);
    await expect(heldBack.isMarked(other)).resolves.toBe(false);
  });
});

describe("NurturingHeldBackService.mark()", () => {
  /** @scenario A sign-up marked held back is greeted on Accept even if the person mark failed */
  it("marks the person too, so the Accept has someone to greet", async () => {
    const { claims } = MemoryNurturingRepositories.create();
    const heldBack = NurturingHeldBackService.create(claims);

    await heldBack.mark(send);

    await expect(heldBack.wasPersonHeld({ userId: "user-1" })).resolves.toBe(true);
  });
});

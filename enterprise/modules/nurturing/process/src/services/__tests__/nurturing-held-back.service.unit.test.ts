// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * @vitest-environment node
 *
 * The marks of sends not made for a held sign-up. @see enterprise/modules/nurturing/specs/nurturing.feature
 */
import { describe, expect, it, vi } from "vitest";

import { MemoryNurturingRepositories } from "../../repositories/memory/memory.nurturing.repositories.ts";
import { NurturingHeldBackService } from "../nurturing-held-back.service.ts";

describe("NurturingHeldBackService.isMarked()", () => {
  const send = { kind: "signed_up" as const, userId: "user-1", organizationId: "org-1" };

  /** @scenario Reading a mark writes nothing */
  it("reads a mark without taking or releasing a claim", async () => {
    const { claims } = MemoryNurturingRepositories.create();
    const heldBack = NurturingHeldBackService.create(claims);
    await heldBack.mark(send);
    const claim = vi.spyOn(claims, "claim");
    const release = vi.spyOn(claims, "release");

    await expect(heldBack.isMarked(send)).resolves.toBe(true);
    await expect(heldBack.isMarked({ ...send, organizationId: "org-2" })).resolves.toBe(false);

    expect(claim).not.toHaveBeenCalled();
    expect(release).not.toHaveBeenCalled();
  });
});

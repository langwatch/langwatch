/**
 * @vitest-environment node
 * A project's managed model key is reused only when the row on its id is that project's own
 * LANGWATCH_MODELS key. Spec: specs/ai-gateway/langwatch-models-api-key-door.feature
 */
import { describe, expect, it } from "vitest";

import type { AppendGatewayAuditInput } from "../../../../repositories/gateway-audit.repository.ts";
import { MemoryGatewayRepositories } from "../../../../repositories/memory/memory.gateway.repositories.ts";
import { VirtualKeyCryptoService } from "../virtual-key-crypto.service.ts";
import { VirtualKeyLangwatchModelsService } from "../virtual-key-langwatch-models.service.ts";

const MANAGED = { id: "lwm_project_1", organizationId: "org_1", projectId: "project_1" };

function harness() {
  const repositories = MemoryGatewayRepositories.create();
  const crypto = VirtualKeyCryptoService.create({ pepper: "test-virtual-key-pepper" });
  const audited: AppendGatewayAuditInput[] = [];
  const managedKeys = VirtualKeyLangwatchModelsService.create({
    transactions: repositories.transactions,
    repository: repositories.virtualKeys,
    changeEvents: repositories.changeEvents,
    auditLog: { append: async (entry) => void audited.push(entry) },
    crypto,
  });
  const seed = (purpose: "USER" | "LANGWATCH_MODELS", organizationId: string) =>
    repositories.virtualKeys.create({
      id: MANAGED.id,
      organizationId,
      name: "Seeded",
      hashedSecret: crypto.hashSecret(crypto.mintSecret()),
      displayPrefix: "lw_vk_",
      config: {},
      createdById: "user_1",
      scopes: [{ scopeType: "PROJECT", scopeId: MANAGED.projectId }],
      purpose,
    });
  const changeKinds = async () =>
    (await repositories.changeEvents.since(MANAGED.organizationId, 0n)).events.map(
      (event) => event.kind,
    );
  return { managedKeys, seed, repositories, changeKinds, audited };
}

describe("VirtualKeyLangwatchModelsService.ensure", () => {
  describe("when the project has no managed model key yet", () => {
    /** @scenario "Making a project's managed model key is in the audit log" */
    it("makes it and records the creation, by the system, with the key it made", async () => {
      const { managedKeys, audited } = harness();

      await managedKeys.ensure(MANAGED);

      expect(audited).toEqual([
        expect.objectContaining({
          organizationId: MANAGED.organizationId,
          actorUserId: "system:read-through-mint",
          action: "gateway.virtual_key.created",
          targetKind: "virtual_key",
          targetId: MANAGED.id,
          after: expect.objectContaining({ id: MANAGED.id }),
        }),
      ]);
    });
  });

  describe("when the project's managed model key exists", () => {
    // supports: "Resolving the same key twice reuses one managed model key"
    it("returns that key", async () => {
      const { managedKeys, seed } = harness();
      await seed("LANGWATCH_MODELS", MANAGED.organizationId);

      const key = await managedKeys.ensure(MANAGED);

      expect(key).toMatchObject({ id: MANAGED.id, purpose: "LANGWATCH_MODELS" });
    });
  });

  describe("when the project's managed model key was revoked or disabled", () => {
    // supports: "A revoked managed model key heals while the LangWatch key is valid"
    it("makes it active again, with a new revision every gateway reads as enabled", async () => {
      const revoked = harness();
      await revoked.seed("LANGWATCH_MODELS", MANAGED.organizationId);
      const before = await revoked.repositories.virtualKeys.revoke({
        id: MANAGED.id,
        organizationId: MANAGED.organizationId,
        revokedById: "user_operator",
      });
      const disabled = harness();
      await disabled.seed("LANGWATCH_MODELS", MANAGED.organizationId);
      await disabled.repositories.virtualKeys.setDisabled({
        id: MANAGED.id,
        organizationId: MANAGED.organizationId,
        disabled: true,
        reason: "operator",
      });

      const healed = await revoked.managedKeys.ensure(MANAGED);
      const enabled = await disabled.managedKeys.ensure(MANAGED);

      expect(healed).toMatchObject({ status: "ACTIVE", revokedAt: null, revokedById: null });
      expect(healed.revision).toBeGreaterThan(before.revision);
      expect(await revoked.changeKinds()).toContain("VK_ENABLED");
      expect(enabled).toMatchObject({ status: "ACTIVE", disabledAt: null, disabledReason: null });
    });
  });

  describe("when a revoked managed model key heals", () => {
    // supports: "A revoked managed model key heals while the LangWatch key is valid"
    it("records who healed it, the system, with the key before and after", async () => {
      const { managedKeys, seed, repositories, audited } = harness();
      await seed("LANGWATCH_MODELS", MANAGED.organizationId);
      await repositories.virtualKeys.revoke({
        id: MANAGED.id,
        organizationId: MANAGED.organizationId,
        revokedById: "user_operator",
      });

      await managedKeys.ensure(MANAGED);

      expect(audited).toEqual([
        expect.objectContaining({
          organizationId: MANAGED.organizationId,
          actorUserId: "system:read-through-mint",
          action: "gateway.virtual_key.enabled",
          targetKind: "virtual_key",
          targetId: MANAGED.id,
          before: expect.objectContaining({ status: "REVOKED" }),
          after: expect.objectContaining({ status: "ACTIVE" }),
        }),
      ]);
    });
  });

  describe("when a customer's revoked key is asked to reactivate as a managed one", () => {
    // supports: "A revoked managed model key heals while the LangWatch key is valid"
    it("refuses, and the customer's key stays revoked", async () => {
      const { seed, repositories } = harness();
      await seed("USER", MANAGED.organizationId);
      await repositories.virtualKeys.revoke({
        id: MANAGED.id,
        organizationId: MANAGED.organizationId,
        revokedById: "user_operator",
      });

      await expect(
        repositories.virtualKeys.reactivateManaged({
          id: MANAGED.id,
          organizationId: MANAGED.organizationId,
        }),
      ).rejects.toThrow(MANAGED.id);
      expect(await repositories.virtualKeys.findByIdGlobal(MANAGED.id)).toMatchObject({
        status: "REVOKED",
      });
    });
  });

  describe("when the row on the project's id is not its managed model key", () => {
    // supports: "A full-access LangWatch key is accepted for the LangWatch models"
    it("refuses a customer key or another organization's key by name", async () => {
      const customer = harness();
      await customer.seed("USER", MANAGED.organizationId);
      const elsewhere = harness();
      await elsewhere.seed("LANGWATCH_MODELS", "org_other");

      await expect(customer.managedKeys.ensure(MANAGED)).rejects.toMatchObject({
        code: "virtual_key_not_found",
      });
      await expect(elsewhere.managedKeys.ensure(MANAGED)).rejects.toMatchObject({
        code: "virtual_key_not_found",
      });
    });
  });
});

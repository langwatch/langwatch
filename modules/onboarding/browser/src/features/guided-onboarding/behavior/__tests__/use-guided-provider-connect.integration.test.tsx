import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * @vitest-environment jsdom
 * @see specs/features/onboarding/guided-welcome-takeover.feature
 */
import { guidedProvidersFor } from "../../model/guided-providers.ts";

const assignRole = vi.fn().mockResolvedValue({});
const recordProvider = vi.fn().mockResolvedValue({});

vi.mock("../../../../behavior/onboarding-api.ts", () => {
  const mutation = (mutateAsync: (input: unknown) => unknown) => ({
    useMutation: () => ({ mutateAsync, isPending: false }),
  });
  return {
    onboardingApi: {
      onboarding: {
        recordProvider: mutation((input) => recordProvider(input)),
        recordProviderSkipped: mutation(vi.fn()),
      },
      modelProvider: {
        setRoleAssignmentForScope: mutation((input) => assignRole(input)),
        getAllForProjectForFrontend: {
          useQuery: () => ({
            refetch: () => Promise.resolve({ data: { openai: { models: ["stored-first"] } } }),
          }),
        },
      },
    },
  };
});

import { useGuidedProviderConnect } from "../use-guided-provider-connect.ts";

describe("given the shared form saved OpenAI with the recommended model kept", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("when recording fails after assignment", () => {
    /** @scenario "Retrying the onboarding record preserves a newer Langy assignment" */
    it("retries only the record and treats a fresh selection as a new assignment", async () => {
      recordProvider.mockRejectedValueOnce(new Error("record failed"));
      const onConnected = vi.fn();
      const openai = guidedProvidersFor().find((provider) => provider.registryKey === "openai")!;
      const { result, rerender } = renderHook(() =>
        useGuidedProviderConnect({ organizationId: "org_1", projectId: "project_1", onConnected }),
      );
      const saved = { chatModel: "gpt-picked" };
      await expect(result.current.onSaved(openai, saved)).rejects.toThrow("record failed");
      expect(onConnected).not.toHaveBeenCalled();
      expect(assignRole).toHaveBeenCalledTimes(1);

      rerender();
      await result.current.onSaved(openai, saved);
      expect(assignRole).toHaveBeenCalledTimes(1);
      expect(recordProvider).toHaveBeenCalledTimes(2);
      expect(onConnected).toHaveBeenCalledOnce();

      await result.current.onSaved(openai, { ...saved });
      expect(assignRole).toHaveBeenCalledTimes(2);
    });
  });

  describe("when the guided step finishes the connection", () => {
    /** @scenario "A connected provider is saved at the organization and becomes Langy's model" */
    it("points Langy at the picked model and records the provider and model", async () => {
      const onConnected = vi.fn();
      const openai = guidedProvidersFor().find((provider) => provider.registryKey === "openai");
      const { result } = renderHook(() =>
        useGuidedProviderConnect({ organizationId: "org_1", projectId: "project_1", onConnected }),
      );

      await result.current.onSaved(openai!, { chatModel: "gpt-picked" });

      expect(assignRole).toHaveBeenCalledWith({
        scopeType: "ORGANIZATION",
        scopeId: "org_1",
        role: "LANGY",
        model: "openai/gpt-picked",
      });
      expect(recordProvider).toHaveBeenCalledWith({
        organizationId: "org_1",
        provider: "openai",
        model: "gpt-picked",
      });
      expect(onConnected).toHaveBeenCalledWith({ provider: "openai", model: "gpt-picked" });
    });
  });
});

/**
 * @vitest-environment jsdom
 * The takeover with LangWatch Models: what is recorded in pick order and where it lands.
 * Spec: specs/features/onboarding/guided-welcome-takeover.feature
 */
import { DesignSystemProvider } from "@langwatch/design-system/provider";
import type { GuidedPath } from "@langwatch/onboarding-contract";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

const flags = vi.hoisted((): Record<string, boolean> => ({}));

vi.mock("@langwatch/browser-host/capabilities", () => ({
  useUiDeployment: () => ({ isSaaS: true }),
}));

vi.mock("@langwatch/feature-flag-client", () => ({
  useFeatureFlag: ({ name }: { name: string }) => ({
    enabled: flags[name] ?? false,
    isLoading: false,
  }),
}));

vi.mock("react-contextual-analytics", () => ({
  AnalyticsBoundary: ({ children }: { children: ReactNode }) => children,
  useAnalytics: () => ({ emit: vi.fn() }),
}));

vi.mock("../hello-screen.tsx", () => ({ HelloScreen: () => null }));

vi.mock("../value-screen.tsx", () => ({
  ValueScreen: ({
    modelsOffered,
    onNext,
  }: {
    modelsOffered?: boolean;
    onNext: (paths: string[]) => void;
  }) => (
    <div data-testid="value-stub" data-models-offered={String(modelsOffered)}>
      <button type="button" onClick={() => onNext(["gateway", "models", "llmops"])}>
        value-next
      </button>
    </div>
  ),
}));

vi.mock("../provider-screen.tsx", () => ({
  ProviderScreen: ({
    modelsOffered,
    onlyModels,
    onSkip,
    onContinueFailed,
  }: {
    modelsOffered?: boolean;
    onlyModels?: boolean;
    onSkip: () => void;
    onContinueFailed: (error: unknown) => void;
  }) => (
    <div
      data-testid="provider-stub"
      data-models-offered={String(modelsOffered)}
      data-only-models={String(onlyModels)}
    >
      <button type="button" onClick={onSkip}>
        provider-skip
      </button>
      <button type="button" onClick={() => onContinueFailed(new Error("save failed"))}>
        provider-continue-fails
      </button>
    </div>
  ),
}));

type MutateOptions = { onSuccess?: (data: unknown) => void };
const recordPaths = vi.fn<(input: unknown, options: MutateOptions) => void>();
vi.mock("../../../../../behavior/onboarding-api.ts", () => ({
  onboardingApi: {
    onboarding: {
      recordPaths: { useMutation: () => ({ mutate: recordPaths, isPending: false }) },
    },
  },
}));

import {
  OnboardingHostApi,
  OnboardingHostProvider,
  type OnboardingFailureNotice,
  type OnboardingScope,
} from "../../../../../model/onboarding-host.ts";
import type { TakeoverPhase } from "../../../model/resume.ts";
import { GuidedTakeover } from "../guided-takeover.tsx";

const landedAt: string[] = [];
const landedIn: string[] = [];
const failures: OnboardingFailureNotice[] = [];

class ModelsTestHost extends OnboardingHostApi {
  scope(): OnboardingScope {
    return { organization: undefined, organizations: [], project: undefined, isLoading: false };
  }
  currentUser() {
    return null;
  }
  sessionStatus() {
    return "authenticated" as const;
  }
  route() {
    return {
      pathname: "/onboarding/welcome",
      asPath: "/onboarding/welcome",
      params: {},
      query: {},
    };
  }
  navigate() {}
  replace() {}
  hardRedirect(to: string) {
    landedAt.push(to);
  }
  setQuery() {}
  featureFlag() {
    return { enabled: false, isLoading: false };
  }
  signOut() {}
  succeeded() {}
  failed(failure: OnboardingFailureNotice) {
    failures.push(failure);
  }
  async copyToClipboard() {
    return true;
  }
  prefersReducedMotion() {
    return true;
  }
  langy() {
    return { dock() {}, queueKickoff() {}, onScopeAnnounced: () => () => undefined };
  }
  sidebar() {
    return { expandGroup() {}, collapseGroup() {}, restoreAll() {} };
  }
  governance() {
    return { setSampleChoice() {} };
  }
  joinOffers() {
    return [];
  }
}

function renderTakeover({
  initialPhase,
  initialPaths,
  returnTo = null,
}: {
  initialPhase: TakeoverPhase;
  initialPaths?: GuidedPath[];
  returnTo?: string | null;
}) {
  return render(
    <DesignSystemProvider forcedTheme="light">
      <OnboardingHostProvider value={new ModelsTestHost()}>
        <GuidedTakeover
          organizationId="org_1"
          organizationName="ACME"
          projectId="proj_1"
          projectSlug="acme-proj"
          userName="Rogerio Chaves"
          usageStyle="For my company"
          initialPhase={initialPhase}
          {...(initialPaths ? { initialPaths } : {})}
          returnTo={returnTo}
          onLand={({ landing, organizationId, returnTo: continuation }) => {
            landedAt.push(continuation ?? landing);
            landedIn.push(organizationId);
          }}
        />
      </OnboardingHostProvider>
    </DesignSystemProvider>,
  );
}

describe("GuidedTakeover with LangWatch Models", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    recordPaths.mockReset();
    landedAt.length = 0;
    landedIn.length = 0;
    failures.length = 0;
    for (const key of Object.keys(flags)) delete flags[key];
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  /** @scenario "Models takes its place in the pick order" */
  it("records the paths with Models where it was picked", () => {
    flags.release_ui_models_enabled = true;
    flags.release_onboarding_models_card = true;
    renderTakeover({ initialPhase: "value" });
    expect(screen.getByTestId("value-stub")).toHaveAttribute("data-models-offered", "true");
    fireEvent.click(screen.getByText("value-next"));
    expect(recordPaths.mock.calls[0]?.[0]).toEqual({
      organizationId: "org_1",
      paths: ["gateway", "models", "llmops"],
    });
  });

  /** @scenario "With either flag off, or while the flags load, the value and provider screens are as before" */
  it("hands the screens no offer when only the area flag is on", () => {
    flags.release_ui_models_enabled = true;
    renderTakeover({ initialPhase: "provider", initialPaths: ["llmops"] });
    expect(screen.getByTestId("provider-stub")).toHaveAttribute("data-models-offered", "false");
  });

  /** @scenario "Models lands on the Models Overview, or on the traces when the area is not available" */
  it("lands on the Models Overview when the area is available", () => {
    flags.release_ui_models_enabled = true;
    renderTakeover({ initialPhase: "provider", initialPaths: ["models"] });
    fireEvent.click(screen.getByText("provider-skip"));
    expect(landedAt).toEqual(["/gateway/models"]);
    expect(landedIn).toEqual(["org_1"]);
  });

  /** @scenario "Models lands on the Models Overview, or on the traces when the area is not available" */
  it("lands on the project's traces when the area is not available", () => {
    renderTakeover({ initialPhase: "provider", initialPaths: ["models"] });
    fireEvent.click(screen.getByText("provider-skip"));
    expect(landedAt).toEqual(["/acme-proj/traces"]);
  });

  /** @scenario "Models lands on the Models Overview, or on the traces when the area is not available" */
  it("lets a pending continuation win over the landing", () => {
    flags.release_ui_models_enabled = true;
    renderTakeover({
      initialPhase: "provider",
      initialPaths: ["models"],
      returnTo: "/cli/auth?user_code=ABCD",
    });
    fireEvent.click(screen.getByText("provider-skip"));
    act(() => {
      vi.advanceTimersByTime(600);
    });
    expect(landedAt).toEqual(["/cli/auth?user_code=ABCD"]);
  });

  /** @scenario "A failed save of the LangWatch choice keeps the person on the provider screen" */
  it("names the failure and does not land when continuing with LangWatch fails", () => {
    flags.release_ui_models_enabled = true;
    renderTakeover({ initialPhase: "provider", initialPaths: ["models"] });
    fireEvent.click(screen.getByText("provider-continue-fails"));
    expect(failures).toHaveLength(1);
    expect(failures[0]?.fallbackTitle).toBe("Couldn't continue without a chat model");
    expect(landedAt).toEqual([]);
    expect(screen.getByTestId("provider-stub")).toBeInTheDocument();
  });

  /** @scenario "A Models-only pick sees LangWatch alone on the provider step" */
  it.each([
    [["models"], "true"],
    [["models", "gateway"], "false"],
    [["gateway"], "false"],
  ] as const)("tells the provider step the picks %j are Models alone: %s", (paths, only) => {
    flags.release_ui_models_enabled = true;
    renderTakeover({ initialPhase: "provider", initialPaths: [...paths] });
    expect(screen.getByTestId("provider-stub")).toHaveAttribute("data-only-models", only);
  });
});

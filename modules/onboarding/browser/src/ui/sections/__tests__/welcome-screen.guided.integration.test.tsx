/**
 * @vitest-environment jsdom
 * The guided welcome: the organization is created leaving the tailor step, Langy takes over, and
 * a reload resumes from the organization's state.
 * Spec: specs/features/onboarding/guided-welcome-takeover.feature
 */
import type { ReleaseFlagToken } from "@langwatch/browser-host/declarations";
import { DesignSystemProvider } from "@langwatch/design-system/provider";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type ComponentType, createElement, forwardRef, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

const flags = vi.hoisted((): Record<string, boolean> => ({}));
const flagsState = vi.hoisted(() => ({
  loading: false,
  loadingFor: {} as Record<string, boolean>,
}));

vi.mock("@langwatch/feature-flag-client", () => ({
  useFeatureFlag: ({ name }: { name: string }) => ({
    enabled: flags[name] ?? false,
    isLoading: flagsState.loadingFor[name] ?? flagsState.loading,
  }),
}));

vi.mock("react-contextual-analytics", () => ({
  AnalyticsBoundary: ({ children }: { children: ReactNode }) => children,
  useAnalytics: () => ({ emit: vi.fn() }),
}));

// Plain elements in place of motion: exit animations would keep the leaving screen mounted.
vi.mock("motion/react", () => {
  const MOTION_PROPS = new Set([
    "animate",
    "initial",
    "exit",
    "variants",
    "custom",
    "layout",
    "transition",
    "whileHover",
    "whileTap",
  ]);
  const plain = (tag: string | ComponentType<Record<string, unknown>>) =>
    forwardRef<HTMLElement, Record<string, unknown>>((props, ref) => {
      const clean: Record<string, unknown> = { ref };
      for (const [key, value] of Object.entries(props)) {
        if (!MOTION_PROPS.has(key)) clean[key] = value;
      }
      return createElement(tag, clean);
    });
  const motion = new Proxy(
    {},
    { get: (_target, tag: string) => (tag === "create" ? plain : plain(tag)) },
  );
  return {
    motion,
    AnimatePresence: ({ children }: { children: ReactNode }) => children,
  };
});

vi.mock("../../elements/inputs/phone-number-input.tsx", () => ({
  PhoneNumberInput: () => <input aria-label="Phone number" />,
}));

vi.mock("../../blocks/loading-screen.tsx", () => ({
  LoadingScreen: () => <div data-testid="loading" />,
}));

const routerState: { query: Record<string, string> } = { query: {} };
const push = vi.fn();

const { registerExperiment } = vi.hoisted(() => ({ registerExperiment: vi.fn() }));
vi.mock("../../../behavior/onboarding-experiment-registration.ts", () => ({
  registerOnboardingExperiment: registerExperiment,
}));

type MutateOptions = {
  onSuccess?: (data: { organizationId: string; projectSlug: string | null }) => void;
  onError?: (error: Error) => void;
};
const initializeOrganization =
  vi.fn<(input: Record<string, unknown>, options: MutateOptions) => void>();
const invalidateOrganizations = vi.fn();
const fetchScopeGraph = vi.fn<() => Promise<{ id: string; slug: string }[]>>();
/** Organization's lent way back to the team, when the test lends one. */
let lentJoinInstead: ComponentType<{ origin?: "web" | "cli" }> | null = null;
vi.mock("../../../behavior/onboarding-api.ts", () => {
  const api = {
    onboarding: {
      initializeOrganization: {
        useMutation: () => ({ mutate: initializeOrganization, isPending: false, isSuccess: false }),
      },
    },
    useUtils: () => ({
      organization: {
        getAll: { invalidate: invalidateOrganizations },
        getScopeGraph: { invalidate: vi.fn(), fetch: fetchScopeGraph },
      },
    }),
  };
  return { api, onboardingApi: api };
});

vi.mock("../../../features/guided-onboarding/ui/takeover/guided-takeover.tsx", () => ({
  GuidedTakeover: (props: {
    organizationId: string;
    projectId?: string;
    projectSlug: string;
    initialPhase: string;
    initialPaths?: string[];
    returnTo: string | null;
    onLand: (input: { landing: string; organizationId: string; returnTo: string | null }) => void;
  }) => (
    <button
      type="button"
      onClick={() =>
        props.onLand({
          landing: "/gateway/models",
          organizationId: props.organizationId,
          returnTo: props.returnTo,
        })
      }
      data-testid="guided-takeover"
      data-org={props.organizationId}
      data-project={props.projectId ?? ""}
      data-slug={props.projectSlug}
      data-phase={props.initialPhase}
      data-paths={(props.initialPaths ?? []).join(",")}
      data-return-to={props.returnTo ?? ""}
    >
      land
    </button>
  ),
}));

import { createBrowserUiAnalytics } from "@langwatch/browser-host/browser-analytics";
import {
  UiHostServicesContextProvider,
  type UiDeployment,
} from "@langwatch/browser-host/capabilities";
import { createUiHostServicesFromHost } from "@langwatch/browser-host/testing";

import { MODELS_LANDING_HOLD_MS } from "../../../features/guided-onboarding/model/landing.ts";
import {
  OnboardingHostApi,
  OnboardingHostProvider,
  type OnboardingFailureNotice,
  type OnboardingFlagReading,
  type OnboardingOrganization,
  type OnboardingScope,
} from "../../../model/onboarding-host.ts";
import { WelcomeScreen } from "../welcome-screen.tsx";

const SAAS_DEPLOYMENT: UiDeployment = {
  isDevelopment: false,
  isSaaS: true,
  hasCloudOps: false,
  appBaseUrl: "https://app.langwatch.ai",
  hasNlpService: true,
  hasLangevals: true,
  hasEmailProvider: true,
};

const failures: OnboardingFailureNotice[] = [];
const hardRedirects: string[] = [];
const queryWrites: Readonly<Record<string, string | undefined>>[] = [];
let organizations: OnboardingOrganization[] = [];

class WelcomeTestHost extends OnboardingHostApi {
  scope(): OnboardingScope {
    return { organization: undefined, organizations, project: undefined, isLoading: false };
  }
  currentUser() {
    return { id: "user_1", email: "r@acme.dev", name: "Rogerio Chaves" };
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
    hardRedirects.push(to);
  }
  setQuery(next: Readonly<Record<string, string | undefined>>) {
    queryWrites.push(next);
  }
  featureFlag({ name }: ReleaseFlagToken): OnboardingFlagReading {
    return { enabled: flags[name] ?? false, isLoading: false };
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
    return lentJoinInstead
      ? [{ key: "organization", JoinOffer: () => null, JoinInstead: lentJoinInstead }]
      : [];
  }
}

afterEach(cleanup);

type PostHogClient = NonNullable<Parameters<typeof createBrowserUiAnalytics>[0]["posthogClient"]>;

/** PostHog is the vendor boundary; the analytics capability in front of it is the real one. */
const posthogCapture = vi.fn();
const posthog: Partial<PostHogClient> = { capture: posthogCapture };

beforeEach(() => {
  posthogCapture.mockReset();
  vi.spyOn(console, "dir").mockImplementation(() => undefined);
});

/** The sign-up completed events that reached PostHog. */
function signUpsSent() {
  return posthogCapture.mock.calls.filter(([name]) => name === "completed.sign_up");
}

function renderWelcome() {
  return render(
    <DesignSystemProvider forcedTheme="light">
      <UiHostServicesContextProvider
        value={{
          ...createUiHostServicesFromHost({
            route: () => ({
              params: {},
              query: routerState.query,
              pathname: "/onboarding/welcome",
            }),
            navigate: (to: string) => push(to),
          }),
          deployment: SAAS_DEPLOYMENT,
          analytics: createBrowserUiAnalytics({
            isSaaS: true,
            posthogClient: posthog as PostHogClient,
            isGtagReady: false,
            isDevelopment: true,
          }),
        }}
      >
        <OnboardingHostProvider value={new WelcomeTestHost()}>
          <WelcomeScreen />
        </OnboardingHostProvider>
      </UiHostServicesContextProvider>
    </DesignSystemProvider>,
  );
}

const next = () => screen.getByRole("button", { name: "Next" });
const usageRadio = (name: string) => screen.getByRole("radio", { name });

/** Fills the organization screen and moves to the tailor step. */
async function reachTailorStep() {
  renderWelcome();
  await screen.findByLabelText("Organization name");
  fireEvent.change(screen.getByLabelText("Organization name"), { target: { value: "ACME" } });
  fireEvent.click(screen.getByRole("checkbox"));
  await waitFor(() => expect(next()).toBeEnabled());
  fireEvent.click(next());
  await screen.findByRole("radio", { name: "Company" });
}

function guidedOrganization(guidedOnboarding: Record<string, unknown>): OnboardingOrganization {
  return {
    id: "org_1",
    name: "ACME",
    primaryIntent: "LLM_OPS",
    signupData: { usage: "For my company", onboardingVariant: "guided", guidedOnboarding },
    teams: [
      { id: "team_personal", name: "Personal", isPersonal: true, projects: [] },
      {
        id: "team_1",
        name: "ACME",
        isPersonal: false,
        projects: [{ id: "proj_1", name: "ACME", slug: "acme-proj" }],
      },
    ],
  };
}

describe("WelcomeScreen in the guided variant", () => {
  beforeEach(() => {
    flags.experiment_onboarding_langy_guided = true;
    flags.release_ui_ai_governance_enabled = false;
    flags.release_ui_models_enabled = false;
    flags.release_onboarding_models_card = false;
    flagsState.loading = false;
    flagsState.loadingFor = {};
    organizations = [];
    routerState.query = {};
    failures.length = 0;
    queryWrites.length = 0;
    push.mockReset();
    initializeOrganization.mockReset();
    invalidateOrganizations.mockReset();
    fetchScopeGraph.mockReset().mockResolvedValue([
      { id: "org_old", slug: "old-co" },
      { id: "org_new", slug: "new-co" },
    ]);
    hardRedirects.length = 0;
    registerExperiment.mockReset();
  });

  describe("when the tailor step opens", () => {
    /** @scenario "The tailor step starts with nothing selected and expands for a company" */
    it("starts with nothing selected and asks the company questions once Company is picked", async () => {
      await reachTailorStep();
      for (const name of ["Company", "Clients", "Myself"]) {
        expect(usageRadio(name)).not.toBeChecked();
      }
      expect(next()).toBeDisabled();
      expect(screen.queryByText("What is your phone number?")).not.toBeInTheDocument();

      await userEvent.click(usageRadio("Company"));
      expect(usageRadio("Company")).toBeChecked();
      expect(await screen.findByText("What is your phone number?")).toBeInTheDocument();
      expect(screen.getByText("How large is your company?")).toBeInTheDocument();
      expect(screen.getByRole("radio", { name: "Cloud" })).toBeInTheDocument();
      expect(next()).toBeDisabled();
    });

    /** @scenario "A company cannot leave the tailor step before its size and deploy plan are picked" */
    it("keeps Next disabled for a company until the size and the deploy plan are picked", async () => {
      await reachTailorStep();
      await userEvent.click(usageRadio("Company"));
      expect(next()).toBeDisabled();

      await userEvent.click(await screen.findByRole("radio", { name: "1-10" }));
      expect(next()).toBeDisabled();

      await userEvent.click(screen.getByRole("radio", { name: "Cloud" }));
      expect(next()).toBeEnabled();
    });
  });

  describe("when the tailor step is left", () => {
    /** @scenario "Leaving the tailor step creates the organization and the project with the variant recorded" */
    /** @scenario "the welcome flow registers the experiment property as soon as the organization is created" */
    it("creates the organization with the guided variant and hands over to Langy's hello", async () => {
      initializeOrganization.mockImplementation((_input, options) =>
        options.onSuccess?.({ organizationId: "org_new", projectSlug: "acme-proj" }),
      );
      await reachTailorStep();
      await userEvent.click(screen.getByText("Company"));
      await userEvent.click(await screen.findByRole("radio", { name: "11-50" }));
      await userEvent.click(await screen.findByRole("radio", { name: "Cloud" }));
      fireEvent.click(next());

      expect(initializeOrganization).toHaveBeenCalledTimes(1);
      expect(initializeOrganization.mock.calls[0]?.[0]).toMatchObject({
        orgName: "ACME",
        primaryIntent: "LLM_OPS",
        signUpData: expect.objectContaining({
          onboardingVariant: "guided",
          usage: "For my company",
          companySize: "11_to_50",
          terms: true,
        }),
      });
      expect(registerExperiment).toHaveBeenCalledWith(
        expect.objectContaining({ variant: "guided" }),
      );
      expect(signUpsSent()).toHaveLength(1);
      expect(invalidateOrganizations).toHaveBeenCalledTimes(1);

      const takeover = await screen.findByTestId("guided-takeover");
      expect(takeover).toHaveAttribute("data-org", "org_new");
      expect(takeover).toHaveAttribute("data-slug", "acme-proj");
      expect(takeover).toHaveAttribute("data-phase", "hello");
      expect(screen.queryByLabelText("Organization name")).not.toBeInTheDocument();
      expect(push).not.toHaveBeenCalled();
    });

    /** @scenario "Creating the new organization records it in the welcome address" */
    it("names the created organization in the address when a member asked for a new one", async () => {
      routerState.query = { new_organization: "1" };
      initializeOrganization.mockImplementation((_input, options) =>
        options.onSuccess?.({ organizationId: "org_new", projectSlug: "acme-proj" }),
      );
      await reachTailorStep();
      await userEvent.click(screen.getByText("Company"));
      await userEvent.click(await screen.findByRole("radio", { name: "11-50" }));
      await userEvent.click(await screen.findByRole("radio", { name: "Cloud" }));
      fireEvent.click(next());

      expect(await screen.findByTestId("guided-takeover")).toHaveAttribute("data-org", "org_new");
      await waitFor(() =>
        expect(queryWrites).toContainEqual(
          expect.objectContaining({ new_organization: "org_new" }),
        ),
      );
    });

    /** Creates org_new as an administrator of org_old, up to the takeover. */
    async function createSecondOrganization() {
      routerState.query = { ...routerState.query, new_organization: "1" };
      organizations = [
        {
          ...guidedOrganization({ paths: ["llmops"], donePaths: [], providerSkippedAt: "x" }),
          id: "org_old",
          slug: "old-co",
        },
      ];
      initializeOrganization.mockImplementation((_input, options) =>
        options.onSuccess?.({ organizationId: "org_new", projectSlug: "new-proj" }),
      );
      await reachTailorStep();
      await userEvent.click(screen.getByText("Company"));
      await userEvent.click(await screen.findByRole("radio", { name: "11-50" }));
      await userEvent.click(await screen.findByRole("radio", { name: "Cloud" }));
      fireEvent.click(next());
      return screen.findByTestId("guided-takeover");
    }

    /** @scenario "Every landing opens in the organization just set up" */
    it("lands an admin with an older organization on the new one's Models page", async () => {
      fireEvent.click(await createSecondOrganization());

      await waitFor(() => expect(hardRedirects).toEqual(["/gateway/models?org=new-co"]));
    });

    /** @scenario "Every landing opens in the organization just set up" */
    it("follows a pending continuation as it was asked for", async () => {
      routerState.query = { return_to: "/cli/auth?user_code=ABCD" };
      fireEvent.click(await createSecondOrganization());

      await waitFor(() => expect(hardRedirects).toEqual(["/cli/auth?user_code=ABCD"]));
      expect(fetchScopeGraph).not.toHaveBeenCalled();
    });

    /** @scenario "Every landing opens in the organization just set up" */
    it("asks for nothing when the new organization is the only one", async () => {
      organizations = [guidedOrganization({ paths: ["models"], donePaths: [] })];
      renderWelcome();
      fireEvent.click(await screen.findByTestId("guided-takeover"));

      expect(hardRedirects).toEqual(["/gateway/models"]);
      expect(fetchScopeGraph).not.toHaveBeenCalled();
    });

    /** @scenario "Both welcome variants report whether the created organization is the first" */
    it("records a member's extra organization as not their first", async () => {
      routerState.query = { new_organization: "1" };
      organizations = [guidedOrganization({ paths: [], donePaths: [] })];
      initializeOrganization.mockImplementation((_input, options) =>
        options.onSuccess?.({ organizationId: "org_new", projectSlug: "acme-proj" }),
      );
      await reachTailorStep();
      await userEvent.click(screen.getByText("Company"));
      await userEvent.click(await screen.findByRole("radio", { name: "11-50" }));
      await userEvent.click(await screen.findByRole("radio", { name: "Cloud" }));
      fireEvent.click(next());

      expect(initializeOrganization).toHaveBeenCalledTimes(1);
      expect(signUpsSent()).toHaveLength(0);
    });

    /** @scenario "A failed organization creation keeps the user on the tailor step" */
    it("reports the named failure and stays on the tailor step with the answers", async () => {
      initializeOrganization.mockImplementation((_input, options) =>
        options.onError?.(new Error("plan_limit")),
      );
      await reachTailorStep();
      await userEvent.click(screen.getByText("Company"));
      await userEvent.click(await screen.findByRole("radio", { name: "1-10" }));
      await userEvent.click(await screen.findByRole("radio", { name: "Cloud" }));
      fireEvent.click(next());

      expect(failures).toEqual([
        expect.objectContaining({ fallbackTitle: "Couldn't finish setting up your organization" }),
      ]);
      expect(screen.queryByTestId("guided-takeover")).not.toBeInTheDocument();
      expect(usageRadio("Company")).toBeChecked();
      expect(signUpsSent()).toHaveLength(0);
    });
  });

  describe("when the flag is off", () => {
    /** @scenario "The classic variant creates the organization at the end of the wizard" */
    it("leaves the tailor step without creating anything", async () => {
      flags.experiment_onboarding_langy_guided = false;
      await reachTailorStep();
      await userEvent.click(screen.getByText("Myself"));
      await waitFor(() => expect(next()).toBeEnabled());
      fireEvent.click(next());
      await screen.findByText("What brings you to LangWatch?");

      expect(initializeOrganization).not.toHaveBeenCalled();
      expect(screen.queryByTestId("guided-takeover")).not.toBeInTheDocument();
    });
  });

  describe("when the welcome page is opened again", () => {
    /** @scenario "A reload after the organization exists resumes at the hello screen" */
    it("resumes at the hello screen when no paths are recorded yet", async () => {
      organizations = [guidedOrganization({ paths: [], donePaths: [] })];
      renderWelcome();
      const takeover = await screen.findByTestId("guided-takeover");
      expect(takeover).toHaveAttribute("data-phase", "hello");
      expect(takeover).toHaveAttribute("data-org", "org_1");
      expect(takeover).toHaveAttribute("data-project", "proj_1");
      expect(push).not.toHaveBeenCalled();
    });

    /** @scenario "A reload after the picks resumes at the provider screen" */
    it("resumes at the provider screen once the paths are recorded", async () => {
      organizations = [guidedOrganization({ paths: ["gateway", "llmops"], donePaths: [] })];
      renderWelcome();
      const takeover = await screen.findByTestId("guided-takeover");
      expect(takeover).toHaveAttribute("data-phase", "provider");
      expect(takeover).toHaveAttribute("data-paths", "gateway,llmops");
      expect(push).not.toHaveBeenCalled();
    });

    /** @scenario "An organization that already has a provider skips only the provider step" */
    it("lands on the guided path's page when the provider is recorded and the tour has not ended", async () => {
      organizations = [
        guidedOrganization({
          paths: ["llmops", "gateway"],
          currentPath: "llmops",
          donePaths: [],
          provider: "openai",
          providerModel: "gpt-5.2",
        }),
      ];
      renderWelcome();
      await waitFor(() => expect(push).toHaveBeenCalledWith("/acme-proj/traces"));
      expect(screen.queryByTestId("guided-takeover")).not.toBeInTheDocument();
    });

    /** @scenario "A resumed landing on models waits for the flag, and no other path waits" */
    it("lands a resumed models path on the Models Overview once the flags answer", async () => {
      flags.release_ui_models_enabled = true;
      organizations = [
        guidedOrganization({
          paths: ["models"],
          currentPath: "models",
          donePaths: [],
          provider: "openai",
          providerModel: "gpt-5.2",
        }),
      ];
      renderWelcome();
      await waitFor(() => expect(push).toHaveBeenCalledWith("/gateway/models"));
    });

    /** @scenario "Every landing opens in the organization just set up" */
    it("selects the resumed organization when the person has another", async () => {
      flags.release_ui_models_enabled = true;
      const resumed = guidedOrganization({
        paths: ["models"],
        currentPath: "models",
        donePaths: [],
        provider: "openai",
        providerModel: "gpt-5.2",
      });
      organizations = [
        {
          ...guidedOrganization({ paths: [], donePaths: [], providerSkippedAt: "x" }),
          id: "org_old",
          slug: "old-co",
        },
        { ...resumed, slug: "acme" },
      ];
      renderWelcome();
      await waitFor(() => expect(push).toHaveBeenCalledWith("/gateway/models?org=acme"));
    });

    /** @scenario "A resumed landing on models waits for the flag, and no other path waits" */
    it("lands a resumed models path on the traces when the Models area is off", async () => {
      organizations = [
        guidedOrganization({
          paths: ["models"],
          currentPath: "models",
          donePaths: [],
          provider: "openai",
          providerModel: "gpt-5.2",
        }),
      ];
      renderWelcome();
      await waitFor(() => expect(push).toHaveBeenCalledWith("/acme-proj/traces"));
    });

    /** @scenario "A resumed landing on models waits for the flag, and no other path waits" */
    it("holds a resumed models landing while the flags load, and holds nothing else", async () => {
      flagsState.loading = true;
      organizations = [
        guidedOrganization({
          paths: ["models"],
          currentPath: "models",
          donePaths: [],
          provider: "openai",
          providerModel: "gpt-5.2",
        }),
      ];
      const held = renderWelcome();
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(push).not.toHaveBeenCalled();
      held.unmount();

      organizations = [
        guidedOrganization({
          paths: ["llmops"],
          currentPath: "llmops",
          donePaths: [],
          provider: "openai",
          providerModel: "gpt-5.2",
        }),
      ];
      renderWelcome();
      await waitFor(() => expect(push).toHaveBeenCalledWith("/acme-proj/traces"));
    });

    /** @scenario "A resumed landing on models waits for the flag, and no other path waits" */
    it("does not wait for the card flag when the Models area has answered", async () => {
      flags.release_ui_models_enabled = true;
      flagsState.loadingFor = { release_onboarding_models_card: true };
      organizations = [
        guidedOrganization({
          paths: ["models"],
          currentPath: "models",
          donePaths: [],
          provider: "openai",
          providerModel: "gpt-5.2",
        }),
      ];
      renderWelcome();
      await waitFor(() => expect(push).toHaveBeenCalledWith("/gateway/models"));
    });

    /** @scenario "A resumed landing on models waits for the flag, and no other path waits" */
    it("gives up waiting for a flag that never answers and lands on the traces", async () => {
      flagsState.loading = true;
      organizations = [
        guidedOrganization({
          paths: ["models"],
          currentPath: "models",
          donePaths: [],
          provider: "openai",
          providerModel: "gpt-5.2",
        }),
      ];
      renderWelcome();
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(push).not.toHaveBeenCalled();
      await waitFor(() => expect(push).toHaveBeenCalledWith("/acme-proj/traces"), {
        timeout: MODELS_LANDING_HOLD_MS + 2000,
      });
    }, 10_000);

    /** @scenario "A reload after the guide ended leaves the welcome page" */
    it("sends the user into the product once the provider step is skipped", async () => {
      organizations = [
        guidedOrganization({
          paths: ["gateway"],
          donePaths: [],
          providerSkippedAt: "2026-09-05T10:00:00.000Z",
        }),
      ];
      renderWelcome();
      await waitFor(() => expect(push).toHaveBeenCalledWith("/acme-proj"));
      expect(screen.queryByTestId("guided-takeover")).not.toBeInTheDocument();
    });

    /** @scenario "A classic organization is never shown the takeover" */
    it("sends a classic organization's member into the product", async () => {
      organizations = [
        {
          ...guidedOrganization({ paths: [], donePaths: [] }),
          signupData: { usage: "For my company", onboardingVariant: "classic" },
        },
      ];
      renderWelcome();
      await waitFor(() => expect(push).toHaveBeenCalledWith("/acme-proj"));
      expect(screen.queryByTestId("guided-takeover")).not.toBeInTheDocument();
    });

    /** @scenario "A member asking for a new organization gets the form, not their organization's guide" */
    it("draws the creation form instead of resuming the guide of an organization they had", async () => {
      routerState.query = { new_organization: "1" };
      organizations = [guidedOrganization({ paths: [], donePaths: [] })];
      renderWelcome();
      expect(await screen.findByLabelText("Organization name")).toBeInTheDocument();
      expect(screen.queryByTestId("guided-takeover")).not.toBeInTheDocument();
      expect(push).not.toHaveBeenCalled();
    });

    /** @scenario "A reloaded new-organization welcome resumes the organization it created" */
    it("resumes the guide of the organization the address names after a reload", async () => {
      routerState.query = { new_organization: "org_2" };
      organizations = [
        guidedOrganization({ paths: [], donePaths: [] }),
        { ...guidedOrganization({ paths: [], donePaths: [] }), id: "org_2", name: "Second" },
      ];
      renderWelcome();
      const takeover = await screen.findByTestId("guided-takeover");
      expect(takeover).toHaveAttribute("data-org", "org_2");
    });

    /** @scenario "A reloaded new-organization welcome resumes the organization it created" */
    it("lands on the created organization's guided page after a reload, never a second form", async () => {
      routerState.query = { new_organization: "org_2" };
      organizations = [
        {
          ...guidedOrganization({
            paths: ["llmops"],
            currentPath: "llmops",
            donePaths: [],
            provider: "openai",
            providerModel: "gpt-5.2",
          }),
          id: "org_2",
        },
      ];
      renderWelcome();
      await waitFor(() => expect(push).toHaveBeenCalledWith("/acme-proj/traces"));
      expect(screen.queryByLabelText("Organization name")).not.toBeInTheDocument();
    });

    it("hands a pending continuation to the takeover", async () => {
      routerState.query = { return_to: "/cli/auth?user_code=ABCD" };
      organizations = [guidedOrganization({ paths: [], donePaths: [] })];
      renderWelcome();
      expect(await screen.findByTestId("guided-takeover")).toHaveAttribute(
        "data-return-to",
        "/cli/auth?user_code=ABCD",
      );
    });
  });
});

describe("WelcomeScreen in the classic variant", () => {
  beforeEach(() => {
    flags.experiment_onboarding_langy_guided = false;
    flags.release_ui_ai_governance_enabled = false;
    organizations = [];
    routerState.query = {};
    hardRedirects.length = 0;
    lentJoinInstead = null;
    initializeOrganization.mockReset();
    initializeOrganization.mockImplementation((_input, options) =>
      options.onSuccess?.({ organizationId: "org_new", projectSlug: "acme-proj" }),
    );
  });

  async function finishClassicFlow() {
    await reachTailorStep();
    await userEvent.click(screen.getByText("Myself"));
    await waitFor(() => expect(next()).toBeEnabled());
    fireEvent.click(next());
    await screen.findByText("What brings you to LangWatch?");
    fireEvent.click(next());
    const finish = await screen.findByRole("button", { name: "Finish" });
    await waitFor(() => expect(finish).toBeEnabled());
    fireEvent.click(finish);
  }

  describe("given the reader's domain matches an organization already on LangWatch", () => {
    /** @scenario "Creating an organization on a matching domain is nudged, never blocked" */
    it("draws the lent way back under the step and still creates the organization", async () => {
      lentJoinInstead = ({ origin }) => (
        <button type="button" data-testid="join-instead" data-origin={origin}>
          Join Acme instead
        </button>
      );
      renderWelcome();

      const action = await screen.findByTestId("join-instead");
      expect(action).toHaveAttribute("data-origin", "web");
      const name = screen.getByLabelText("Organization name");
      expect(name).toBeEnabled();
      expect(
        next().compareDocumentPosition(action) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      cleanup();

      await finishClassicFlow();

      expect(initializeOrganization).toHaveBeenCalledTimes(1);
      expect(hardRedirects).toEqual(["/onboarding/product?projectSlug=acme-proj"]);
    });
  });

  describe("when the last screen is finished", () => {
    /** @scenario "Both welcome variants report whether the created organization is the first" */
    it("records the sign-up of a person creating their first organization", async () => {
      await finishClassicFlow();

      expect(signUpsSent()).toHaveLength(1);
    });

    it("creates the organization with the full sign-up answers and lands on the product step", async () => {
      await finishClassicFlow();

      expect(initializeOrganization.mock.calls[0]?.[0]).toMatchObject({
        orgName: "ACME",
        signUpData: expect.objectContaining({
          usage: "For myself",
          terms: true,
          featureUsage: "",
        }),
      });
      expect(hardRedirects).toEqual(["/onboarding/product?projectSlug=acme-proj"]);
    });

    it("finishes a pending continuation instead of the product step", async () => {
      routerState.query = { return_to: "/cli/auth?user_code=ABCD" };

      await finishClassicFlow();

      expect(hardRedirects).toEqual(["/cli/auth?user_code=ABCD"]);
    });

    it("ignores a continuation that is not a same-origin path", async () => {
      routerState.query = { return_to: "//evil.example/steal" };

      await finishClassicFlow();

      expect(hardRedirects).toEqual(["/onboarding/product?projectSlug=acme-proj"]);
    });

    it.each(["/\\evil.example/steal", "/\t/evil.example/steal"])(
      "ignores a continuation a browser reads as another host (%j)",
      async (returnTo) => {
        routerState.query = { return_to: returnTo };

        await finishClassicFlow();

        expect(hardRedirects).toEqual(["/onboarding/product?projectSlug=acme-proj"]);
      },
    );
  });
});

describe("WelcomeScreen going back from the intent step", () => {
  beforeEach(() => {
    flags.experiment_onboarding_langy_guided = false;
    flags.release_ui_ai_governance_enabled = true;
    organizations = [];
    routerState.query = {};
  });

  /** @scenario "Going back to the organization step keeps what was typed" */
  it("keeps the organization name and the terms tick", async () => {
    renderWelcome();
    await screen.findByLabelText("Organization name");
    fireEvent.change(screen.getByLabelText("Organization name"), { target: { value: "ACME" } });
    fireEvent.click(screen.getByRole("checkbox"));
    await waitFor(() => expect(next()).toBeEnabled());
    fireEvent.click(next());
    await userEvent.click(await screen.findByText("Track AI coding agents"));

    fireEvent.click(screen.getByRole("button", { name: "Back" }));

    expect(await screen.findByLabelText("Organization name")).toHaveValue("ACME");
    expect(screen.getByRole("checkbox")).toBeChecked();
  });
});

describe("WelcomeScreen terms agreement", () => {
  let user: ReturnType<typeof userEvent.setup>;

  beforeEach(async () => {
    flags.experiment_onboarding_langy_guided = false;
    organizations = [];
    routerState.query = {};
    user = userEvent.setup();
    renderWelcome();
    await screen.findByLabelText("Organization name");
  });

  /** @scenario "Clicking the terms sentence or its box ticks the agreement" */
  it("ticks and unticks from the sentence and from the box, once per click", async () => {
    await user.click(screen.getByText(/I agree to the LangWatch/));
    expect(screen.getByRole("checkbox")).toBeChecked();

    await user.click(screen.getByTestId("terms-agreement-box"));
    expect(screen.getByRole("checkbox")).not.toBeChecked();
  });

  /** @scenario "Opening the terms link leaves the agreement as it was" */
  it("does not tick the agreement when the terms link is opened", async () => {
    await user.click(screen.getByRole("link", { name: /Terms/ }));

    expect(screen.getByRole("checkbox")).not.toBeChecked();
  });

  /** @scenario "Opening the privacy link leaves the agreement as it was" */
  it("does not tick the agreement when the privacy link is opened", async () => {
    await user.click(screen.getByRole("link", { name: /Privacy/ }));

    expect(screen.getByRole("checkbox")).not.toBeChecked();
  });

  /** @scenario "The agreement box names both documents to a screen reader" */
  it("gives the box an accessible name naming the terms and the privacy policy", () => {
    expect(
      screen.getByRole("checkbox", { name: /I agree to the LangWatch .*Terms.* and .*Privacy/ }),
    ).toBeInTheDocument();
  });
});

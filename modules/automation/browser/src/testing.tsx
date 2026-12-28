// Fake automation application for testing: fakeAutomationHost provides port mock with recording,
// renderWithAutomationHost mounts tree with query string state management.

import { permissionSatisfiedBy } from "@langwatch/authorization";
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import type { SlackConnectionSaved } from "@langwatch/slack-contract";
import { type RenderResult } from "@testing-library/react";
import { useMemo, useState, type ReactElement, type ReactNode } from "react";

import type { AutomationToast, AutomationToaster } from "./behavior/automation-feedback.ts";
import {
  AutomationHost,
  AutomationHostProvider,
  type AutomationDatasetCreation,
  type AutomationDrawer,
  type AutomationFailureNotice,
  type AutomationOrganization,
  type AutomationProject,
  type AutomationRouteReading,
  type AutomationScope,
  type AutomationSuccessNotice,
  type AutomationTeam,
} from "./model/automation-host.ts";

export type AutomationQuery = Readonly<Record<string, string | undefined>>;

/** One overlay a surface asked the application to open. */
export type RecordedAutomationDrawerOpen = {
  drawer: AutomationDrawer;
  params: Readonly<Record<string, string | undefined>>;
};

/** Everything a surface wrote through the host, in the order it wrote it. */
/** One request to create a dataset without leaving the automation. */
export type AutomationDatasetHandover = {
  created: (dataset: AutomationDatasetCreation) => void;
  returned: () => void;
};

/** One request to create a Slack connection without leaving the automation. */
export type AutomationSlackConnectionHandover = {
  created: (saved: SlackConnectionSaved) => void;
  returned: () => void;
};

export type AutomationHostRecording = {
  navigations: string[];
  queries: { next: AutomationQuery; replace: boolean }[];
  /**
   * RECORDED RATHER THAN SPELLED. The `drawer.` query vocabulary belongs to
   * the composing application, whose own suite pins it; this package states
   * only WHICH overlay a click asked for, and with what.
   */
  drawerOpens: RecordedAutomationDrawerOpen[];
  /** How many times a section closed the drawer stack. */
  drawerCloses: number;
  /**
   * The dataset hand-overs a section asked for, with handlers attached. A
   * sub-flow only means something once one of its two endings happens, so
   * the double records the request and lets the test choose the ending.
   */
  datasetHandovers: AutomationDatasetHandover[];
  slackConnectionHandovers: AutomationSlackConnectionHandover[];
  successes: AutomationSuccessNotice[];
  warnings: AutomationSuccessNotice[];
  infos: AutomationSuccessNotice[];
  failures: AutomationFailureNotice[];
};

export const FAKE_ORGANIZATION: AutomationOrganization = {
  id: "org-1",
  name: "ACME",
  slug: "acme",
};

export const FAKE_TEAM: AutomationTeam = { id: "team-1", name: "Platform", slug: "platform" };

export const FAKE_PROJECT: AutomationProject = {
  id: "proj-1",
  name: "Web App",
  slug: "web-app",
};

export type FakeAutomationHostOptions = {
  /** The grants the viewer holds, read through the authz hierarchy rule. */
  permissions?: readonly string[];
  /**
   * The frontend flags that are on. `"all"` is the default, since the
   * platform suites mocked `useFeatureFlag` to answer yes; name a list
   * when the flag matters.
   */
  enabledFlags?: readonly string[] | "all";
  /** `null` means the scope has not resolved, which several surfaces gate on. */
  organization?: AutomationOrganization | null;
  team?: AutomationTeam | null;
  project?: AutomationProject | null;
  appBaseUrl?: string;
  /** Whether the installation can send email; defaults to true. */
  hasEmailProvider?: boolean;
  allowsInsecureLocalUrls?: boolean;
  /** Path parameters the screen was opened with, for example `{ project: "web-app" }`. */
  params?: Readonly<Record<string, string | undefined>>;
  /** The query string the screen opens on. */
  query?: AutomationQuery;
};

const DEFAULT_APP_BASE_URL = "https://app.langwatch.ai";

export class FakeAutomationHost extends AutomationHost {
  static create(options: FakeAutomationHostOptions = {}): FakeAutomationHost {
    return new FakeAutomationHost({
      options,
      recording: {
        navigations: [],
        queries: [],
        drawerOpens: [],
        drawerCloses: 0,
        datasetHandovers: [],
        slackConnectionHandovers: [],
        successes: [],
        warnings: [],
        infos: [],
        failures: [],
      },
      query: options.query ?? {},
    });
  }

  /** Shared with every host derived from this one, so one read sees them all. */
  readonly recording: AutomationHostRecording;
  readonly query: AutomationQuery;

  private readonly options: FakeAutomationHostOptions;
  private readonly granted: ReadonlySet<string>;
  private readonly commitQuery: ((next: AutomationQuery) => void) | undefined;
  /**
   * Built once per instance rather than per call: the surfaces memoize on the
   * reading, and a fresh object every render would rebuild everything derived
   * from it.
   */
  private readonly routeReading: AutomationRouteReading;

  private constructor({
    options,
    recording,
    query,
    commitQuery,
  }: {
    options: FakeAutomationHostOptions;
    recording: AutomationHostRecording;
    query: AutomationQuery;
    commitQuery?: (next: AutomationQuery) => void;
  }) {
    super();
    this.options = options;
    this.recording = recording;
    this.query = query;
    this.commitQuery = commitQuery;
    this.granted = new Set(options.permissions ?? []);
    this.routeReading = { params: options.params ?? {}, query };
  }

  /** The same host reading a different query, and able to write one back. */
  withQuery({
    query,
    commitQuery,
  }: {
    query: AutomationQuery;
    commitQuery: (next: AutomationQuery) => void;
  }): FakeAutomationHost {
    return new FakeAutomationHost({
      options: this.options,
      recording: this.recording,
      query,
      commitQuery,
    });
  }

  scope(): AutomationScope {
    return {
      organizationId: this.organization()?.id ?? null,
      teamId: this.team()?.id ?? null,
      projectId: this.project()?.id ?? null,
    };
  }

  organization(): AutomationOrganization | undefined {
    const configured = this.options.organization;
    if (configured === void 0) return FAKE_ORGANIZATION;
    return configured ?? void 0;
  }

  team(): AutomationTeam | undefined {
    const configured = this.options.team;
    if (configured === void 0) return FAKE_TEAM;
    return configured ?? void 0;
  }

  project(): AutomationProject | undefined {
    const configured = this.options.project;
    if (configured === void 0) return FAKE_PROJECT;
    return configured ?? void 0;
  }

  hasPermission(permission: string): boolean {
    return permissionSatisfiedBy({ granted: this.granted, requested: permission });
  }

  appBaseUrl(): string {
    return this.options.appBaseUrl ?? DEFAULT_APP_BASE_URL;
  }

  hasEmailProvider(): boolean {
    return this.options.hasEmailProvider ?? true;
  }

  allowsInsecureLocalUrls(): boolean {
    return this.options.allowsInsecureLocalUrls ?? false;
  }

  /** On only when named: "all" keeps the pages every older suite renders. */
  isQueryEditorEnabled(): boolean | undefined {
    const flags = this.options.enabledFlags;
    return Array.isArray(flags) && flags.includes("release_online_evaluations_editor");
  }

  route(): AutomationRouteReading {
    return this.routeReading;
  }

  setQuery(next: AutomationQuery, options?: { replace?: boolean }): void {
    this.recording.queries.push({ next, replace: options?.replace ?? false });
    this.commitQuery?.(next);
  }

  navigate(to: string): void {
    this.recording.navigations.push(to);
  }

  openDrawer(request: {
    drawer: AutomationDrawer;
    params?: Readonly<Record<string, string | undefined>>;
  }): void {
    this.recording.drawerOpens.push({
      drawer: request.drawer,
      params: request.params ?? {},
    });
  }

  closeDrawer(): void {
    this.recording.drawerCloses += 1;
  }

  createDataset(handover: AutomationDatasetHandover): void {
    this.recording.datasetHandovers.push(handover);
  }

  createSlackConnection(handover: AutomationSlackConnectionHandover): void {
    this.recording.slackConnectionHandovers.push(handover);
  }

  succeeded(notice: AutomationSuccessNotice): void {
    this.recording.successes.push(notice);
  }

  warned(notice: AutomationSuccessNotice): void {
    this.recording.warnings.push(notice);
  }

  informed(notice: AutomationSuccessNotice): void {
    this.recording.infos.push(notice);
  }

  failed(failure: AutomationFailureNotice): void {
    this.recording.failures.push(failure);
  }

  /**
   * The one line `apps/ui` would show for this failure: the fallback the
   * real feedback host service uses for an unnamed code, so a test
   * never depends on copy that lives in a registry this package can't see.
   */
  describeFailure(failure: AutomationFailureNotice): string {
    return failure.title ?? failure.fallbackTitle;
  }
}

export function fakeAutomationHost(options: FakeAutomationHostOptions = {}): FakeAutomationHost {
  return FakeAutomationHost.create(options);
}

export type RecordingAutomationToaster = AutomationToaster & {
  /** Every toast the code under test raised, in order. */
  readonly toasts: AutomationToast[];
};

export function recordingAutomationToaster(): RecordingAutomationToaster {
  const toasts: AutomationToast[] = [];
  return {
    toasts,
    create: (toast: AutomationToast) => {
      toasts.push(toast);
    },
  };
}

/**
 * The address, held where React can see it change. `setQuery` replaces
 * the whole query string -- a key left out is a key removed -- the
 * contract every filtering, paginating or tab-selecting surface relies on.
 */
function AutomationHostHarness({
  host,
  children,
}: {
  host: FakeAutomationHost;
  children: ReactNode;
}) {
  const [query, setQuery] = useState<AutomationQuery>(host.query);
  const live = useMemo(
    () => host.withQuery({ query, commitQuery: (next) => setQuery(next) }),
    [host, query],
  );
  return <AutomationHostProvider value={live}>{children}</AutomationHostProvider>;
}

/** Mounts an automations surface the way its frontend feature mounts it. */
export function renderWithAutomationHost(
  element: ReactElement,
  { host }: { host: FakeAutomationHost },
): RenderResult {
  const hosted = (shown: ReactNode) => (
    <AutomationHostHarness host={host}>{shown}</AutomationHostHarness>
  );
  const rendered = renderWithDesignSystem(hosted(element));
  return { ...rendered, rerender: (next) => rendered.rerender(hosted(next)) };
}

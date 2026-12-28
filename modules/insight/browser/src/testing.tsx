/**
 * What an insight test mounts instead of an application: a double for `InsightHostApi`, the
 * design system, and the real tRPC hooks over a transport whose network the test answers.
 * Notices, navigations, query and clipboard writes and Langy asks are RECORDED, not performed.
 */

import { UiHostServicesContextProvider } from "@langwatch/browser-host/capabilities";
import { type UiLend, uiDeclarations } from "@langwatch/browser-host/declarations";
import { createUiHostServicesFromHost } from "@langwatch/browser-host/testing";
import { createUiQueryClient } from "@langwatch/browser/query-client";
import { answeringUiTransport, type UiProcedureAnswer } from "@langwatch/browser/testing-transport";
import { DesignSystemProvider } from "@langwatch/design-system/provider";
import type { InsightEntry } from "@langwatch/insight-contract";
import type { LangyAskRequest } from "@langwatch/langy-contract";
import { nowInstant } from "@langwatch/time";
import { act, render, type RenderResult } from "@testing-library/react";
import {
  cloneElement,
  type ReactElement,
  type ReactNode,
  useReducer,
  useSyncExternalStore,
} from "react";

import { insightApi } from "./behavior/insight-api.ts";
import {
  type InsightFailureNotice,
  InsightHostApi,
  type InsightHostProject,
  InsightHostProvider,
  type InsightSuccessNotice,
} from "./model/insight-host.ts";

export type StubInsightHostOptions = {
  project?: InsightHostProject | undefined;
  /** `release_insights`; on unless a test says otherwise. */
  enabled?: boolean | undefined;
  /** `release_dashboards`; on unless a test says otherwise. */
  dashboardsEnabled?: boolean | undefined;
  /** `release_insight_actions`; off unless a test says otherwise, so a card draws as before it. */
  actionsEnabled?: boolean | undefined;
  /** A viewer unless a test says otherwise: `analytics:view` is all insight asks for. */
  permissions?: readonly string[];
  query?: Readonly<Record<string, string | undefined>>;
  /** A browser with no clipboard, or one that refuses the write. */
  clipboardRefuses?: boolean;
};

/** A host that answers from fixtures and records everything it is told. */
export class StubInsightHost extends InsightHostApi {
  readonly successes: InsightSuccessNotice[] = [];
  /** Notices that are neither a success nor a failure, oldest first. */
  readonly notices: InsightSuccessNotice[] = [];
  readonly failures: InsightFailureNotice[] = [];
  readonly navigations: string[] = [];
  readonly queries: Readonly<Record<string, string | undefined>>[] = [];
  readonly langyAsks: LangyAskRequest[] = [];
  /** Every text written to the clipboard, oldest first. */
  readonly clipboard: string[] = [];
  private readonly queryListeners = new Set<() => void>();

  constructor(private readonly options: StubInsightHostOptions = {}) {
    super();
  }

  project(): InsightHostProject | undefined {
    return "project" in this.options ? this.options.project : { id: "project-1", slug: "acme" };
  }

  isEnabled(): boolean | undefined {
    return "enabled" in this.options ? this.options.enabled : true;
  }

  isActionsEnabled(): boolean | undefined {
    return "actionsEnabled" in this.options ? this.options.actionsEnabled : false;
  }

  isDashboardsEnabled(): boolean | undefined {
    return "dashboardsEnabled" in this.options ? this.options.dashboardsEnabled : true;
  }

  hasPermission(permission: string): boolean {
    return (this.options.permissions ?? ["analytics:view"]).includes(permission);
  }

  query(): Readonly<Record<string, string | undefined>> {
    return this.queries.at(-1) ?? this.options.query ?? {};
  }

  setQuery(next: Readonly<Record<string, string | undefined>>): void {
    this.queries.push(next);
    for (const listener of this.queryListeners) listener();
  }

  readonly onQuery = (listener: () => void): (() => void) => {
    this.queryListeners.add(listener);
    return () => void this.queryListeners.delete(listener);
  };

  navigate(to: string): void {
    this.navigations.push(to);
  }

  succeeded(notice: InsightSuccessNotice): void {
    this.successes.push(notice);
  }

  informed(notice: InsightSuccessNotice): void {
    this.notices.push(notice);
  }

  failed(failure: InsightFailureNotice): void {
    this.failures.push(failure);
  }

  copyToClipboard(text: string): Promise<boolean> {
    if (this.options.clipboardRefuses) return Promise.resolve(false);
    this.clipboard.push(text);
    return Promise.resolve(true);
  }

  askLangy(request: LangyAskRequest): void {
    this.langyAsks.push(request);
  }
}

/** A host whose `release_insights` answer a test can turn off after the first draw. */
export class FlippableInsightHost extends StubInsightHost {
  on = true;

  override isEnabled(): boolean {
    return this.on;
  }
}

/**
 * Draws `children()` beside a "Turn flag off" button that flips the host and redraws: the host is
 * read on render, so the flip alone changes nothing until something redraws. `children` is a
 * function because a fixed element would let React skip re-rendering it.
 */
export function FlagSwitch({
  host,
  children,
}: {
  host: FlippableInsightHost;
  children: () => ReactNode;
}) {
  const [, redraw] = useReducer((count: number) => count + 1, 0);
  return (
    <>
      {children()}
      <button
        type="button"
        onClick={() => {
          host.on = false;
          redraw();
        }}
      >
        Turn flag off
      </button>
    </>
  );
}

/** Redraws the element on every `setQuery`, as the router does when the address changes. */
function RedrawnOnQuery({ host, element }: { host: StubInsightHost; element: ReactElement }) {
  useSyncExternalStore(host.onQuery, () => host.queries.length);
  return cloneElement(element);
}

/**
 * Renders one element inside the harness and hands back the host it recorded on. `lends` is what a
 * peer lends by token (§10.1); none unless given. `readHint` stands in for the server's read hints:
 * every read is asked again. `swapHost` puts another host over the same tree, as a URL query does.
 */
export function renderWithInsightHost({
  element,
  answer,
  host = new StubInsightHost(),
  lends = [],
}: {
  element: ReactElement;
  answer: UiProcedureAnswer;
  host?: StubInsightHost;
  lends?: readonly UiLend[];
}): RenderResult & {
  host: StubInsightHost;
  readHint: () => Promise<void>;
  swapHost: (next: StubInsightHost) => void;
} {
  const queryClient = createUiQueryClient({ onMutationError: () => void 0 });
  const capabilities = {
    ...createUiHostServicesFromHost({
      route: () => ({ params: {}, query: {} }),
      navigate: () => void 0,
    }),
    declarations: uiDeclarations([
      { name: "analytics", installation: { capabilities: {}, lends } },
    ]),
  };
  const transport = answeringUiTransport(answer);
  const tree = (mounted: StubInsightHost) => (
    <DesignSystemProvider forcedTheme="light">
      <UiHostServicesContextProvider value={capabilities}>
        <insightApi.Provider client={transport} queryClient={queryClient}>
          <InsightHostProvider value={mounted}>
            <RedrawnOnQuery host={mounted} element={element} />
          </InsightHostProvider>
        </insightApi.Provider>
      </UiHostServicesContextProvider>
    </DesignSystemProvider>
  );
  const rendered = render(tree(host));
  return {
    ...rendered,
    host,
    readHint: () => queryClient.invalidateQueries(),
    swapHost: (next) => rendered.rerender(tree(next)),
  };
}

/** An unseen insight filed now that stays true for 7 days; a test overrides what it is about. */
export function insightEntry(overrides: Partial<InsightEntry> = {}): InsightEntry {
  return {
    id: "insight-1",
    title: "Checkout errors doubled",
    body: "Checkout errors doubled overnight.",
    tone: "bad",
    topic: null,
    validDays: 7,
    lwql: null,
    replay: null,
    source: null,
    turnSource: null,
    board: null,
    filedVia: "chat",
    audience: "person",
    ownerUserId: "user-filer",
    filedByUserId: "user-filer",
    findingKey: null,
    actions: [],
    draft: null,
    filedAt: nowInstant().epochMilliseconds,
    renewedAt: null,
    seenAt: null,
    archivedAt: null,
    keptAt: null,
    postponedUntil: null,
    ...overrides,
  };
}

/**
 * Lets a query that is going to fire do so: the effect starts it, the batch link sends it on a
 * timer, then the transport answers across microtasks. Absence and its positive control share it;
 * the positive control is what makes this round count safe: it proves the rounds suffice to read.
 */
export async function flushReads(): Promise<void> {
  for (let round = 0; round < 5; round += 1) {
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
  }
}

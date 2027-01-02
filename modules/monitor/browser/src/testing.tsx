/**
 * Test fixture: a fake host adapter that records what the screen asked; time
 * zone is fixed for deterministic assertions.
 */

import {
  UiHostServicesContextProvider,
  type UiHostServices,
} from "@langwatch/browser-host/capabilities";
import { uiDeclarations } from "@langwatch/browser-host/declarations";
import { createUiHostServicesFromHost } from "@langwatch/browser-host/testing";
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { type LangyAsk, LangyAskToken } from "@langwatch/langy-client";
import {
  type SavedModelNoticeProps,
  SavedModelNoticeToken,
} from "@langwatch/model-provider-client";
import { type PromptTextareaProps, PromptTextareaToken } from "@langwatch/prompt-client";
import { type TraceListRowProps, TraceListRowToken } from "@langwatch/trace-client";
import { type CodeBlockEditorProps, CodeBlockEditorToken } from "@langwatch/workflow-client";
import type { ReactElement } from "react";

import {
  MonitorHostApi,
  MonitorHostProvider,
  type MonitorCopyTarget,
  type MonitorFailureNotice,
  type MonitorOverlayRequest,
  type MonitorRouteReading,
  type MonitorScope,
  type MonitorSuccessNotice,
} from "./model/monitor-host.ts";

const DEFAULT_TARGETS: MonitorCopyTarget[] = [
  { id: "proj-1", name: "Acme / Engineering / Web App", canCreate: true },
  { id: "proj-2", name: "Acme / Engineering / Batch", canCreate: false },
];

export class FakeMonitorHost extends MonitorHostApi {
  readonly overlays: MonitorOverlayRequest[] = [];
  readonly navigations: string[] = [];
  /** Finishes the last create-an-evaluator steps the screen opened, as saving one does. */
  finishCreatingEvaluator: ((evaluatorId: string) => void) | undefined = undefined;
  evaluatorInputs: readonly string[] = [];
  /** The rows last handed to "Add to Dataset". */
  datasetRows: readonly Readonly<Record<string, string>>[] = [];
  readonly successes: MonitorSuccessNotice[] = [];
  readonly failures: MonitorFailureNotice[] = [];

  constructor(
    private readonly options: {
      scope?: Partial<MonitorScope>;
      grants?: ReadonlySet<string>;
      copyTargets?: readonly MonitorCopyTarget[];
      query?: Readonly<Record<string, string | undefined>>;
      params?: Readonly<Record<string, string | undefined>>;
      timeZone?: string;
      editorEnabled?: boolean;
    } = {},
  ) {
    super();
  }

  scope(): MonitorScope {
    return { projectId: "proj-1", projectSlug: "web-app", ...this.options.scope };
  }

  hasPermission(permission: string): boolean {
    return (
      this.options.grants ??
      new Set(["evaluations:view", "evaluations:manage", "analytics:view", "experiments:view"])
    ).has(permission);
  }

  copyTargets(): readonly MonitorCopyTarget[] {
    return this.options.copyTargets ?? DEFAULT_TARGETS;
  }

  timeZone(): string {
    return this.options.timeZone ?? "Europe/Amsterdam";
  }

  route(): MonitorRouteReading {
    return { params: this.options.params ?? {}, query: this.options.query ?? {} };
  }

  navigate(to: string): void {
    this.navigations.push(to);
  }

  isEditorEnabled(): boolean | undefined {
    return this.options.editorEnabled ?? false;
  }

  openOverlay(request: MonitorOverlayRequest): void {
    this.overlays.push(request);
  }

  createEvaluator(request: Parameters<MonitorHostApi["createEvaluator"]>[0]): void {
    this.finishCreatingEvaluator = request.onCreated;
    this.evaluatorInputs = request.inputs;
  }

  addToDataset(rows: readonly Readonly<Record<string, string>>[]): void {
    this.datasetRows = rows;
  }

  succeeded(notice: MonitorSuccessNotice): void {
    this.successes.push(notice);
  }

  failed(failure: MonitorFailureNotice): void {
    this.failures.push(failure);
  }
}

/** Prompt's text editor as a plain textarea: what a test types is what the form receives. */
function PromptTextareaDouble({
  value,
  onChange,
  variables,
  hasError,
  minHeight: _minHeight,
  messages,
  ...rest
}: PromptTextareaProps) {
  const prompt = (
    <textarea
      value={value}
      data-variables={variables.join(",")}
      aria-invalid={hasError || undefined}
      onChange={(event) => onChange(event.target.value)}
      {...rest}
    />
  );
  if (!messages) return prompt;
  const edit = (index: number, content: string) =>
    messages.onChange(
      messages.value.map((message, at) => (at === index ? { ...message, content } : message)),
    );
  return (
    <div>
      <button
        type="button"
        data-testid="editing-mode-switch"
        disabled={!!messages.unavailable}
        title={messages.unavailable}
        onClick={() => messages.onModeChange(messages.mode === "prompt" ? "messages" : "prompt")}
      >
        {messages.mode === "prompt" ? "Prompt" : "Messages"}
      </button>
      {messages.mode === "prompt" ? (
        prompt
      ) : (
        <div data-testid="judge-messages" data-variables={variables.join(",")}>
          {messages.value.map((message, index) => (
            <textarea
              key={index}
              aria-label={`${message.role} message`}
              data-testid={`judge-message-${index}`}
              value={message.content}
              onChange={(event) => edit(index, event.target.value)}
            />
          ))}
          <button
            type="button"
            data-testid="add-user-message"
            onClick={() => messages.onChange([...messages.value, { role: "user", content: "" }])}
          >
            Add user message
          </button>
        </div>
      )}
    </div>
  );
}

/** Workflow's code editor as a plain textarea. */
function CodeBlockEditorDouble({ code, onChange, inputs = [] }: CodeBlockEditorProps) {
  return (
    <textarea
      aria-label="Code"
      data-testid="judge-code"
      data-inputs={inputs.map(({ identifier }) => identifier).join(",")}
      value={code}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}

/** Trace's list row as its id, texts and trailing slot, so a test reads what it was handed. */
function TraceListRowDouble({ traceId, note, input, match, opens, trailing }: TraceListRowProps) {
  return (
    <div data-testid={`trace-list-row-${traceId}`} data-opens={opens}>
      <span>{`trace row ${traceId} ${note ?? ""}`}</span>
      {input !== undefined && <span data-testid={`trace-list-input-${traceId}`}>{input}</span>}
      {match !== undefined && (
        <span data-testid={`trace-list-match-${traceId}`}>{`${match.label}: ${match.text}`}</span>
      )}
      {trailing}
    </div>
  );
}

/** What Langy was asked through the lent operations, newest last. */
export const langyAsks: Parameters<LangyAsk["ask"]>[0][] = [];

const LANGY_ASK_DOUBLE: LangyAsk = {
  ask: (request) => void langyAsks.push(request),
  startChat: () => void 0,
  onScreen: () => void 0,
};

/** Model-provider's shutdown notice as the models it was asked about. */
function SavedModelNoticeDouble({ models }: SavedModelNoticeProps) {
  return models.length > 0 ? <p>Notice for {models.join(", ")}</p> : null;
}

/** The editors, rows and Langy operations other modules lend the screens, as plain doubles. */
export const MONITOR_TEST_LENDERS = [
  {
    name: "model-provider",
    installation: {
      capabilities: {},
      lends: [
        { token: SavedModelNoticeToken, load: async () => ({ default: SavedModelNoticeDouble }) },
      ],
    },
  },
  {
    name: "trace",
    installation: {
      capabilities: {},
      lends: [{ token: TraceListRowToken, load: async () => ({ default: TraceListRowDouble }) }],
    },
  },
  {
    name: "langy",
    installation: {
      capabilities: {},
      lends: [{ token: LangyAskToken, load: async () => ({ default: LANGY_ASK_DOUBLE }) }],
    },
  },
  {
    name: "prompt",
    installation: {
      capabilities: {},
      lends: [
        { token: PromptTextareaToken, load: async () => ({ default: PromptTextareaDouble }) },
      ],
    },
  },
  {
    name: "workflow",
    installation: {
      capabilities: {},
      lends: [
        { token: CodeBlockEditorToken, load: async () => ({ default: CodeBlockEditorDouble }) },
      ],
    },
  },
];

/** Renders the screen inside the Design System's provider, a host and the lent editors. */
export function renderWithMonitorHost(
  element: ReactElement,
  host: FakeMonitorHost = new FakeMonitorHost(),
) {
  const services: UiHostServices = {
    ...createUiHostServicesFromHost({
      route: () => ({ params: {}, query: {} }),
      navigate: () => void 0,
    }),
    declarations: uiDeclarations(MONITOR_TEST_LENDERS),
  };
  return {
    host,
    ...renderWithDesignSystem(
      <UiHostServicesContextProvider value={services}>
        <MonitorHostProvider value={host}>{element}</MonitorHostProvider>
      </UiHostServicesContextProvider>,
    ),
  };
}

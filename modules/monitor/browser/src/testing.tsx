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
import { type ModelSelectorProps, ModelSelectorToken } from "@langwatch/model-provider-client";
import { type PromptTextareaProps, PromptTextareaToken } from "@langwatch/prompt-client";
import { Temporal } from "@langwatch/time";
import {
  type TraceListRowProps,
  TraceListRowToken,
  type TracePickerProps,
  TracePickerToken,
} from "@langwatch/trace-client";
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
      judgeRouted?: boolean;
      langWatchJudgeOn?: boolean;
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

  isJudgeRouted(): boolean | undefined {
    return this.options.judgeRouted ?? false;
  }

  isLangWatchJudgeOn(): boolean | undefined {
    return this.options.langWatchJudgeOn ?? false;
  }

  openOverlay(request: MonitorOverlayRequest): void {
    this.overlays.push(request);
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
  fixMissing,
  ...rest
}: PromptTextareaProps) {
  const text = messages ? messages.value.map(({ content }) => content).join("\n") : value;
  const read = [...text.matchAll(/{{\s*(\w+)\s*}}/g)].map(([, name = ""]) => name);
  const missing = [...new Set(read)].filter((name) => !variables.includes(name));
  const fix = missing.length > 0 ? fixMissing?.(missing) : undefined;
  const banner = fix && (
    <button type="button" data-testid="fix-missing-variables" onClick={fix.onFix}>
      {fix.label}
    </button>
  );
  if (!messages) {
    return (
      <>
        <textarea
          value={value}
          data-variables={variables.join(",")}
          aria-invalid={hasError || undefined}
          onChange={(event) => onChange(event.target.value)}
          {...rest}
        />
        {banner}
      </>
    );
  }
  const edit = (index: number, content: string) =>
    messages.onChange(
      messages.value.map((message, at) => (at === index ? { ...message, content } : message)),
    );
  return (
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
      {banner}
    </div>
  );
}

/** Model-provider's picker as the picked id and a button per model of LangWatch's own. */
function ModelSelectorDouble({ model, onChange, builtInModels = [] }: ModelSelectorProps) {
  return (
    <>
      <span data-testid="llm-model">{model}</span>
      {builtInModels.map(({ value, label }) => (
        <button key={value} type="button" onClick={() => onChange(value)}>
          {label}
        </button>
      ))}
    </>
  );
}

/** Workflow's code editor as a plain textarea. */
function CodeBlockEditorDouble({
  code,
  onChange,
  inputs = [],
  outputs = [],
}: CodeBlockEditorProps) {
  const required = outputs.filter(({ isOptional }) => !isOptional);
  return (
    <textarea
      aria-label="Code"
      data-testid="judge-code"
      data-inputs={inputs.map(({ identifier }) => identifier).join(",")}
      data-outputs={outputs.map(({ identifier }) => identifier).join(",")}
      data-required-outputs={required.map(({ identifier }) => identifier).join(",")}
      value={code}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}

/** The traces the picker double hands back: two of one conversation, and one of none. */
export const PICKED_TRACES = [
  {
    traceId: "picked_1",
    occurredAtMs: Temporal.Instant.from("2026-12-01T00:00:00Z").epochMilliseconds,
    conversationId: "thread_1",
  },
  {
    traceId: "picked_2",
    occurredAtMs: Temporal.Instant.from("2026-12-02T00:00:00Z").epochMilliseconds,
    conversationId: "thread_1",
  },
  {
    traceId: "picked_3",
    occurredAtMs: Temporal.Instant.from("2026-12-03T00:00:00Z").epochMilliseconds,
  },
];

/** Trace's picker as its words and the press that picks, so a test reads what it was handed. */
function TracePickerDouble({ instruction, actionLabel, max, picked, ...on }: TracePickerProps) {
  return (
    <dialog open aria-label="Trace Explorer" data-max={max}>
      <p>{instruction}</p>
      <p>{`${picked.length} picked before`}</p>
      <button type="button" onClick={() => on.onPick(PICKED_TRACES)}>
        {actionLabel}
      </button>
      <button type="button" onClick={on.onClose}>
        Cancel
      </button>
    </dialog>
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

/** The editors, rows and Langy operations other modules lend the screens, as plain doubles. */
export const MONITOR_TEST_LENDERS = [
  {
    name: "trace",
    installation: {
      capabilities: {},
      lends: [
        { token: TraceListRowToken, load: async () => ({ default: TraceListRowDouble }) },
        { token: TracePickerToken, load: async () => ({ default: TracePickerDouble }) },
      ],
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
    name: "model-provider",
    installation: {
      capabilities: {},
      lends: [{ token: ModelSelectorToken, load: async () => ({ default: ModelSelectorDouble }) }],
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

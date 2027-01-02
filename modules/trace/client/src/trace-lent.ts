/** Trace UI that reads trace's own data, lent by token to the modules that show it (§10, §10.1). */

import { uiTokens } from "@langwatch/module";
import type {
  AnnotationQueueConversationProps,
  RenderInputOutputProps,
  SetupWithAgentButtonProps,
  TraceEditButtonProps,
  TraceIdPeekProps,
} from "@langwatch/trace-contract";
import type { ConversationRoleMode, DisplayPart } from "@langwatch/trace-contract/conversation";
import type { ComponentType, ReactElement, ReactNode } from "react";

export type { RenderInputOutputProps, TraceIdPeekProps };

/** What a surface hands trace's agent actions menu: copy a prompt, ask Langy, or read docs. */
export type AgentActionsMenuProps = {
  /** Labels the default outline button. Ignored when `trigger` is given. */
  triggerLabel?: string;
  /** The surface's own trigger: one element, because `Menu.Trigger asChild` clones it. */
  trigger?: ReactElement;
  /** Match the sibling buttons of the surface this sits in. */
  size?: "sm" | "md";
  /** Null where the surface knows Langy is out of reach; otherwise `useCanAskLangy` decides. */
  langy: {
    prompt: string;
    label: string;
    hint: string;
    /** Takes the prompt instead of the Langy store, for a surface animating its own composer. */
    onAsk?: (prompt: string) => void;
  } | null;
  copy: {
    /** What the reader gets while the skill is on its way; absent, the setup prompt of `skill`. */
    prompt?: string;
    label: string;
    hint: string;
    copiedTitle: string;
    /** The skill whose instructions the copy carries, when there is one. */
    skill?: string;
    /** A freshly minted token to put in front of those instructions. */
    apiKey?: string;
    /** The endpoint that token belongs to, on a self-hosted deployment. */
    endpoint?: string;
  };
  docs: {
    href: string;
    label: string;
    hint: string;
    /** Overrides the book glyph where the surface reads better with another. */
    icon?: ComponentType<{ size?: number }>;
  };
};

/** The part of an audio element playback drives; structural, so no DOM type is named. */
export type ConversationAudioElement = {
  readonly paused: boolean;
  pause(): void;
  play(): Promise<void>;
};

/** Playback for one audio part, as the host's sequential player hands it out. */
export type ConversationAudioPlayback = {
  ref: (element: ConversationAudioElement | null) => void;
  onPlay: () => void;
  onEnded: () => void;
};

/** Draws one media part; the host owns stored-object probing and playback. */
export type RenderConversationMediaPart = (input: {
  part: Extract<DisplayPart, { kind: "media" }>["part"];
  projectId: string;
  audioPlayback?: ConversationAudioPlayback;
}) => ReactNode;

/** What a screen hands trace's conversation renderer: parts flattened by the trace kit. */
export type ConversationThreadProps = {
  parts: DisplayPart[];
  /** `compact` is a grid-cell preview: smaller type, no turn separators. */
  variant?: "compact" | "regular";
  /** `scenario` swaps the sides so the agent under test reads as the subject. */
  roleMode?: ConversationRoleMode;
  labels?: { user?: string; assistant?: string };
  /** Owns the stored objects behind any media parts. */
  projectId: string;
  renderPartActions?: (part: DisplayPart) => ReactNode;
  shouldAutoScroll?: boolean;
  /** Draws a reply that parses as JSON as a value tree, not markdown. */
  shouldRenderStructuredOutput?: boolean;
  panel?: { contentMaxWidth: string };
  /** A reply was asked for and has not begun arriving. */
  hasPendingReply?: boolean;
  /** Numbers turns from the start and offers trace affordances as traces land. */
  live?: boolean;
  renderMediaPart: RenderConversationMediaPart;
  renderTurnSeparator?: (input: { index: number; traceId?: string; live: boolean }) => ReactNode;
  audioPlaybackFor?: (part: DisplayPart) => ConversationAudioPlayback | undefined;
};

/** What a screen hands trace's hover peek around a trigger of its own. */
export type TracePreviewHoverCardProps = {
  traceId: string;
  children: ReactNode;
};

/** What a screen hands trace's list row: one trace drawn as the Trace Explorer lists it. */
export type TraceListRowProps = {
  traceId: string;
  /** Approximate trace time (ms epoch), a partition-pruning hint for the row's read. */
  occurredAtMs?: number;
  /** Quiet words between the row's duration and cost, such as how many turns it has. */
  note?: string;
  /** Text shown as the input in place of the trace's own, such as the last user message. */
  input?: string;
  /** The part of the trace the screen matched, shown in place of its input and output. */
  match?: { label: string; text: string };
  /** The view of the trace the row's name opens; the trace itself when absent. */
  opens?: "trace" | "conversation";
  /** What the screen puts at the row's end, such as a verdict or a Run button. */
  trailing?: ReactNode;
};

/** One trace picked in the Trace Explorer's window. */
export type PickedTrace = {
  traceId: string;
  /** When the trace happened (ms epoch), which bounds a read of it. */
  occurredAtMs: number;
  conversationId?: string;
};

/** What a screen hands the Trace Explorer it opens over itself to pick traces from. */
export type TracePickerProps = {
  title: string;
  /** One line under the title: what the picked traces are for. */
  instruction: string;
  actionLabel: string;
  /** The most traces the screen can use. */
  max: number;
  /** The traces already picked, which open selected. */
  picked: readonly PickedTrace[];
  onPick: (traces: PickedTrace[]) => void;
  onClose: () => void;
};

/** A trace field a mapping row reads, as dataset's mapping editor names it (restated, §10.1). */
type TraceMappingSource =
  | "trace_id"
  | "thread_id"
  | "timestamp"
  | "input"
  | "output"
  | "contexts"
  | "contexts.string_list"
  | "metrics.total_cost"
  | "metrics.first_token_ms"
  | "metrics.total_time_ms"
  | "metrics.prompt_tokens"
  | "metrics.completion_tokens"
  | "metrics.total_tokens"
  | "spans"
  | "spans.llm.input"
  | "spans.llm.output"
  | "metadata"
  | "evaluations"
  | "annotations"
  | "events"
  | "threads"
  | "threads_until_current"
  | "formatted_trace"
  | "matched_result"
  | "";

/** A thread field a mapping row reads (restated, §10.1). */
type ThreadMappingSource = "thread_id" | "traces" | "formatted_traces" | "";

/** The mapping a check form edits: fields to read and the expansions that fan them out. */
export type EvaluatorTracesMappingState = {
  mapping: Record<
    string,
    | {
        source: TraceMappingSource;
        key?: string;
        subkey?: string;
        selectedFields?: string[];
        type?: "trace";
      }
    | {
        source: ThreadMappingSource;
        key?: string;
        subkey?: string;
        selectedFields?: string[];
        type: "thread";
      }
  >;
  expansions: ("spans.llm.span_id" | "spans.all.span_id" | "annotations.id" | "events.event_id")[];
};

/** What a check form hands trace's mapping editor, which reads its own sample traces. */
export type EvaluatorTracesMappingProps = {
  targetFields: string[];
  traceMapping?: EvaluatorTracesMappingState;
  setTraceMapping?: (mapping: EvaluatorTracesMappingState) => void;
  disableExpansions?: boolean;
  /** What a column can read off the evaluation result an automation matched, where it has one. */
  matchedResultFields?: readonly { key: string; label: string }[];
};

/** One row another screen holds, as text by value name: `input`, `output`, `expected_output`. */
export type DatasetRowValues = Readonly<Record<string, string>>;

/** What a caller hands trace's "Add to Dataset" drawer: traces to read, or rows it holds. */
export type UiAddDatasetRecordDrawerProps = {
  traceId?: string;
  selectedTraceIds?: string[] | string;
  /** The dataset to start on. */
  datasetId?: string;
  onSuccess?: () => void;
  /** Set in the address when the rows come from `readRows`, which the address cannot hold. */
  isFromRows?: boolean;
  readRows?: () => readonly DatasetRowValues[];
};

const trace = uiTokens("trace");

/** Trace's drawer another module opens, by token. */
export const AddDatasetRecordDrawerToken =
  trace.drawer<UiAddDatasetRecordDrawerProps>("addDatasetRecord");

export const RenderInputOutputToken = trace.component<RenderInputOutputProps>("renderInputOutput");
export const TraceIdPeekToken = trace.component<TraceIdPeekProps>("traceIdPeek");
export const SetupWithAgentButtonToken =
  trace.component<SetupWithAgentButtonProps>("setupWithAgentButton");
export const AnnotationQueueConversationToken = trace.component<AnnotationQueueConversationProps>(
  "annotationQueueConversation",
);
export const EvaluatorTracesMappingToken =
  trace.component<EvaluatorTracesMappingProps>("evaluatorTracesMapping");
export const TraceEditButtonToken = trace.component<TraceEditButtonProps>("traceEditButton");
export const AgentActionsMenuToken = trace.component<AgentActionsMenuProps>("agentActionsMenu");
export const ConversationThreadToken =
  trace.component<ConversationThreadProps>("conversationThread");
export const TracePreviewHoverCardToken =
  trace.component<TracePreviewHoverCardProps>("tracePreviewHoverCard");
export const TraceListRowToken = trace.component<TraceListRowProps>("traceListRow");
export const TracePickerToken = trace.component<TracePickerProps>("tracePicker");

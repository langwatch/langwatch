/**
 * Tool-call activity for an assistant turn. Everything here is a CARD.
 */
import {
  Box,
  chakra,
  HStack,
  IconButton,
  Text,
  VStack,
  keyframes,
} from "@langwatch/design-system/primitives";
import { Tooltip } from "@langwatch/design-system/tooltip";
import { useReducedMotion } from "@langwatch/design-system/use-reduced-motion";
import { readCliErrorDocument } from "@langwatch/handled-error/langwatch-handled-error";
import {
  cliToolResultPayload,
  cliToolResultSchema,
  isLangyCallStoppedText,
  parseCliJson,
} from "@langwatch/langy-contract";
import type { UIMessage } from "ai";
import { AlertCircle, Braces, Check, ChevronRight, Layers3 } from "lucide-react";
import { Fragment, type ReactNode, useEffect, useRef, useState } from "react";

import { useLangyStore } from "../../../../behavior/langy.store.ts";
import { useLangyDevMode } from "../../../../behavior/use-langy-dev-mode.ts";
import {
  type CapabilityCommand,
  commandOfToolCall,
} from "../../../../model/langy-capability-digest.ts";
import {
  type CapabilityProgress,
  isProposalOutput,
  resolveCapability,
  resolveCapabilityProgress,
} from "../../../../model/langy-capability-registry.ts";
import { isNotificationToolPart } from "../../../../model/langy-notifications.ts";
import { isPlanToolPart } from "../../../../model/langy-plan.ts";
import { langyThinkingShimmerStyles } from "../../../../model/values/langy-shimmer.ts";
import { LangyFailureReference } from "../../../../ui/elements/langy-failure-reference.tsx";
import { LangyInterruptedNote } from "../../../../ui/elements/langy-interrupted-note.tsx";
import { isCodeAccessToolPart } from "../../../tools/model/langy-code-access-tool.ts";
import {
  isQuestionToolPart,
  questionToolCardParts,
} from "../../../tools/model/langy-question-tool.ts";
import { isSayToolPart } from "../../../tools/model/langy-say-tool.ts";
import { isSecretSnippetToolPart } from "../../../tools/model/langy-secret-snippet-tool.ts";
import { useLangyAwaitingApproval } from "../../behavior/use-langy-awaiting-approval.ts";
import {
  isAnsweredByGitHubConnectCard,
  isSandboxCredentialFault,
  type LangyToolErrorPresentation,
  presentLangyToolError,
  readerMustAct,
} from "../../model/logic/langy-tool-failure.ts";
import {
  commandOf,
  describeToolCall,
  effectiveToolName,
} from "../../model/logic/langy-tool-label.ts";
import { LangyCapabilityPendingCard } from "./capabilities/langy-capability-pending-card.tsx";
import {
  type CapabilityToolCall,
  hasCapabilityCard,
  LangyCapabilityRenderer,
  toolResultForCapability,
} from "./capabilities/langy-capability-renderer.tsx";
import { isReaderDecision, LangyFailedStepCard } from "./langy-failed-step-card.tsx";
import { hasToolErrorActions, LangyToolErrorActions } from "./langy-tool-error-card.tsx";

const dotPulse = keyframes`
  0%, 100% { opacity: 1; transform: scale(1); }
  50%      { opacity: 0.4; transform: scale(0.72); }
`;

/**
 * The old label table lived here. It is gone.
 */

type ToolPartLike = {
  type?: string;
  state?: string;
  toolName?: string;
  toolCallId?: string;
  input?: unknown;
  output?: unknown;
  errorText?: string;
  /** The recorded result digest, on durable parts of CLI calls (additive). */
  digest?: unknown;
  result?: unknown;
};

/**
 * The minimal view every reader here needs — just the ordered parts. Loosened
 * from `UIMessage` so a SUBSET of parts (one plan step's attributed calls) can be
 * rendered through the same functions as a whole message (LangyPlanCard).
 */
export type PartsView = { parts: readonly unknown[] };

// AI-SDK tool states that mean the call has settled (success, error, denied).
const DONE_STATES = new Set(["output-available", "output-error", "output-denied"]);

// A settled call that FAILED. It has no result to draw, so it stays on the
// honest raw-JSON path rather than pretending to be a card.
const FAILED_STATES = new Set(["output-error", "output-denied"]);

/**
 * The concrete thing a call is acting on, pulled off its input.
 */

/** A single tool call, kept for the raw / developer-mode JSON view. */
export type ToolCall = {
  toolCallId?: string;
  name: string;
  state: string;
  input: unknown;
  output: unknown;
  errorText?: string;
};

export type ActivityGroup = {
  key: string;
  /** What the group is doing, in human words. Never a tool's name. */
  label: string;
  /** The concrete thing — the command, the file, the skill's purpose. */
  detail?: string;
  done: boolean;
  calls: ToolCall[];
  /** @see Sequenced */
  order: number;
  /**
   * The part index of the group's LATEST call.
   */
  lastOrder: number;
};

export type FailedToolCall = {
  id: string;
  call: ToolCall;
  presentation: LangyToolErrorPresentation;
  /** The tool as called (`local_bash`), before a command rename; local-tool checks read it. */
  sourceToolName: string | undefined;
  /** @see Sequenced */
  order: number;
};

/**
 * WHERE in the turn a rendered block belongs — the index of the earliest tool part that
 * feeds it.
 */
export type Sequenced = { order: number };

/** The raw tool name: `dynamic-tool` carries it, `tool-<name>` encodes it. */
function rawToolName(part: ToolPartLike): string | undefined {
  const type = part.type;
  if (!type) return undefined;
  if (type === "dynamic-tool") return part.toolName;
  if (type.startsWith("tool-")) return type.slice("tool-".length);
  return undefined;
}

/**
 * The name a part should be TREATED as — the single entry point for every reader below.
 */
function partToolName(part: ToolPartLike): string | undefined {
  const raw = rawToolName(part);
  if (!raw) return undefined;
  return effectiveToolName(raw, part.input);
}

/** Shape a part into the minimal call the capability layer reasons about. */
function partToCall(part: ToolPartLike, name: string): CapabilityToolCall {
  return {
    name,
    state: part.state ?? "unknown",
    input: part.input,
    output: part.output,
    ...(part.digest !== undefined ? { digest: part.digest } : {}),
    ...(part.result !== undefined ? { result: part.result } : {}),
  };
}

/**
 * A line that ANNOUNCES a failure — anchored to the start of one on purpose.
 * `Error:` must be unindented: successful reads indent it as a field label.
 */
const CLI_FAILURE_LINE =
  /^[\s>]*(?:✖|failed to\b|request failed\b|self_signed_cert_in_chain\b)|^error:/im;

/** The leading exit code of a sandbox console (`renderBashOutput`); it wins over the line check. */
const CONSOLE_EXIT_CODE = /^exit code: (\d+)(?:\n|$)/;

/** The raw text an output carries, bare or in the `{ text }` envelope. */
function outputText(output: unknown): string | undefined {
  if (typeof output === "string") return output;
  if (!output || typeof output !== "object" || !("text" in output)) {
    return undefined;
  }
  const text = (output as { text?: unknown }).text;
  return typeof text === "string" ? text : undefined;
}

/**
 * The CONSOLE of a call that came through the CLI ENVELOPE — the `{ kind: "text", text
 * }` result. `null` for anything else, and that is the whole point of the function.
 */
function cliConsoleTextOf(document: unknown): string | null {
  if (!document || typeof document !== "object" || Array.isArray(document)) {
    return null;
  }
  const envelope = document as { kind?: unknown; text?: unknown };
  return envelope.kind === "text" && typeof envelope.text === "string" ? envelope.text : null;
}

/**
 * Some CLI adapters finish a call with `output-available` even when the command itself
 * reported a handled failure. Treat the rendered CLI failure as the source of truth: it
 * must never receive the green capability receipt.
 */
function renderedToolFailure(part: ToolPartLike): boolean {
  if (FAILED_STATES.has(part.state ?? "")) return true;

  const raw = part.output;
  const text = outputText(raw);
  const document = text !== undefined ? parseCliJson(text) : raw;
  if (readCliErrorDocument(document).kind === "error") return true;

  // ONE parse, read twice. An output that IS the JSON string has already been
  // parsed into `document`, and that parse is the envelope the console read
  // wants; an output that is already an object IS the envelope, and `document`
  // is the parse of the text it carries — which is where a nested handled
  // failure hides, and not the envelope at all.
  const envelope = typeof raw === "string" ? document : raw;
  const consoleText = cliConsoleTextOf(envelope);
  if (consoleText === null) return false;
  const exitCode = CONSOLE_EXIT_CODE.exec(consoleText)?.[1];
  if (exitCode !== undefined) return exitCode !== "0";
  return CLI_FAILURE_LINE.test(consoleText);
}

/**
 * Memoise a parts reader on the array it read.
 */
function memoizeOnParts<T>(read: (message: PartsView) => T): (message: PartsView) => T {
  const cache = new WeakMap<readonly unknown[], T>();
  return (message) => {
    const cached = cache.get(message.parts);
    if (cached !== undefined || cache.has(message.parts)) return cached as T;
    const value = read(message);
    cache.set(message.parts, value);
    return value;
  };
}

/**
 * The settled tool calls in a message that render as bespoke domain-capability
 * cards (task #12), in first-seen order. The complement of the activity groups:
 * a call is EITHER a capability card OR an activity line, never both.
 */
export const toCapabilityCalls = memoizeOnParts(readCapabilityCalls);

function readCapabilityCalls(
  message: PartsView,
): ({ id: string; call: CapabilityToolCall } & Sequenced)[] {
  const result: ({ id: string; call: CapabilityToolCall } & Sequenced)[] = [];
  message.parts.forEach((rawPart, index) => {
    const part = rawPart as ToolPartLike;
    const name = partToolName(part);
    if (!name) return;
    const call = partToCall(part, name);
    if (!hasCapabilityCard(call)) return;
    result.push({
      id: part.toolCallId ?? `${name}:${result.length}`,
      call,
      order: index,
    });
  });
  return selectTraceCards(result);
}

/** The rows a trace search surfaced — 0 for the empty "nothing matched". */
function traceRowCount(output: unknown): number {
  // `output` belongs to a call selected by `hasCapabilityCard`, so legacy
  // documents have already crossed the one compatibility adapter there.
  const result = toolResultForCapability({
    name: "langwatch.trace.search",
    state: "output-available",
    input: {},
    output,
  });
  return result?.kind === "card" && result.card === "traces" ? result.payload.traces.length : 0;
}

/**
 * A trace-sample card is a fact about the TURN — the traces it surfaced — not about one
 * tool call. But the Analytics skill probes with several `trace search` calls, most of
 * which legitimately match nothing, and one that actually answers.
 */
function selectTraceCards<T extends { id: string; call: CapabilityToolCall }>(entries: T[]): T[] {
  const isTrace = (call: CapabilityToolCall) => resolveCapability(call.name)?.render === "traces";

  const traceEntries = entries.filter((e) => isTrace(e.call));
  if (traceEntries.length <= 1) return entries;

  const answered = new Set(
    traceEntries.filter((e) => traceRowCount(e.call.result ?? e.call.output) > 0).map((e) => e.id),
  );
  const anyAnswered = answered.size > 0;

  let keptEmpty = false;
  return entries.filter((e) => {
    if (!isTrace(e.call)) return true;
    if (answered.has(e.id)) return true;
    // An empty probe beside a search that answered is noise; a stack of empty
    // probes with no answer collapses to the first, so "nothing matched" is
    // said once.
    if (anyAnswered || keptEmpty) return false;
    keptEmpty = true;
    return true;
  });
}

/** A capability call still in flight — rendered as an in-progress card. */
export type PendingCapability = {
  id: string;
  progress: CapabilityProgress;
  detail?: string;
  /**
   * The parsed command, when the call is a CLI invocation — what lets the
   * pending card start hydrating rows from the query BEFORE the result
   * exists (the progressive start-frame path).
   */
  command: CapabilityCommand | null;
  /** @see Sequenced */
  order: number;
};

/**
 * The capability calls that are still RUNNING, in first-seen order.
 */
export const toPendingCapabilities = memoizeOnParts(readPendingCapabilities);

function readPendingCapabilities(message: PartsView): PendingCapability[] {
  const pending: PendingCapability[] = [];
  message.parts.forEach((rawPart, index) => {
    const part = rawPart as ToolPartLike;
    const name = partToolName(part);
    if (!name) return;
    if (DONE_STATES.has(part.state ?? "")) return;
    const progress = resolveCapabilityProgress(name);
    if (!progress) return;
    pending.push({
      id: part.toolCallId ?? `${name}:${pending.length}`,
      progress,
      detail: describeToolCall({ name, input: part.input }).detail,
      command: commandOfToolCall({ name, input: part.input }),
      order: index,
    });
  });
  return pending;
}

/**
 * True when a message has anything for LangyToolActivity to render — an activity card,
 * an in-flight capability, or a settled capability card.
 */
export function hasLangyActivity(message: PartsView): boolean {
  return (
    toCapabilityCalls(message).length > 0 ||
    toPendingCapabilities(message).length > 0 ||
    toFailedToolCalls(message).length > 0 ||
    toActivityGroups(message).length > 0
  );
}

/** The failed calls in a message: receipt rows tagged failed, or cards the reader acts on. */
export const toFailedToolCalls = memoizeOnParts(readFailedToolCalls);

function readFailedToolCalls(message: PartsView): FailedToolCall[] {
  const failures: FailedToolCall[] = [];
  message.parts.forEach((rawPart, index) => {
    const part = rawPart as ToolPartLike;
    if (!renderedToolFailure(part)) return;
    // A call the user's own Stop ended (a question, a local command) is no failed step.
    if (isLangyCallStoppedText(part.errorText)) return;
    const name = partToolName(part);
    if (!name) return;
    const sourceToolName = rawToolName(part);
    const described = describeToolCall({ name, input: part.input });
    const call: ToolCall = {
      toolCallId: part.toolCallId,
      name,
      state: part.state ?? "unknown",
      input: part.input,
      output: part.output,
      errorText: part.errorText,
    };
    failures.push({
      id: part.toolCallId ?? `${name}:${failures.length}`,
      call,
      presentation: presentLangyToolError({
        title: described.title,
        errorText: part.errorText ?? part.output,
        toolName: sourceToolName,
      }),
      sourceToolName,
      order: index,
    });
  });
  return failures;
}

/**
 * Collapse a message's tool parts into ordered activity groups. First-seen
 * order is preserved; a group is `done` only once every tool call in it has
 * settled, so a group with any in-flight call still reads as pending.
 */
export const toActivityGroups = memoizeOnParts(readActivityGroups);

/** A tool part another surface draws (a card, a said line, the plan), so it is no activity row. */
function isDrawnAsItsOwnCard(part: ToolPartLike): boolean {
  // The plan tool (`todowrite`/`todoread`) is NEVER an activity card — it is
  // the checklist itself (LangyPlanCard), so it must not also collapse into a
  // shimmering "Planning…" row.
  if (isPlanToolPart(part)) return true;
  // The `say` tool is a line of Langy's own words, drawn as reply prose where
  // the call happened (message-content); an activity row for it would only
  // say a line was said.
  if (isSayToolPart(part)) return true;
  // The `question` tool is the interactive choices card (ADR-060 §6, rendered
  // by MessageContent), never a raw activity card. It waits on the USER, so as
  // an activity it read as a dead "Question…" stuck in-flight forever. Only a
  // payload the choices contract can actually render is excluded — a broken
  // one stays here, where raw honesty belongs.
  const rendersAsAChoicesCard = isQuestionToolPart(part) && questionToolCardParts(part).length > 0;
  if (rendersAsAChoicesCard) return true;
  // The `code_access` tool is the code access card (ADR-129), for the same
  // reason: it speaks to the person, not to the model, and the card carries
  // its whole life.
  if (isCodeAccessToolPart(part)) return true;
  // The `secret_snippet` tool is the secret snippet card, rendered by message-content: an
  // activity row for it would only say a card was drawn.
  if (isSecretSnippetToolPart(part)) return true;
  // The notification tools say nothing to the reader of the thread: the offer
  // is its own card, and a notification (or a refused one) belongs outside it.
  return isNotificationToolPart(part);
}

function readActivityGroups(message: PartsView): ActivityGroup[] {
  const order: string[] = [];
  const byKey = new Map<string, ActivityGroup>();

  message.parts.forEach((rawPart, index) => {
    const part = rawPart as ToolPartLike;
    if (isDrawnAsItsOwnCard(part)) return;
    const name = partToolName(part);
    if (!name) return;

    // A tool call whose output is a staged proposal renders as a ProposalCard.
    if (isProposalOutput(part.output)) return;
    // A failed call is drawn from toFailedToolCalls, as a failed row of the receipt
    // or its own card. It must never get the green checkmark of a completed activity.
    // A call the user's own Stop ended stays an unfinished row, drawn interrupted once settled.
    const stopped = isLangyCallStoppedText(part.errorText);
    if (renderedToolFailure(part) && !stopped) return;
    // A call whose name maps to a capability is a CARD for its whole life —
    // the pending shell while it runs, the bespoke card once it settles. Only a
    // failed one falls back here (there is no result to draw, so raw JSON is
    // the honest answer).
    const isKnownCapability = resolveCapability(name) !== null;
    const stillRunning = isKnownCapability && !DONE_STATES.has(part.state ?? "");
    const drawsItsOwnCard = hasCapabilityCard(partToCall(part, name));
    if (stillRunning || drawsItsOwnCard) {
      return;
    }

    // What this call is DOING — read from its input, not its type. `bash`
    // running `langwatch trace search` says "Searching traces"; the `skill` tool
    // says which skill and what it is for. Never "Coding", never "Skill".
    const described = describeToolCall({ name, input: part.input });
    const key = described.key;
    const done = !stopped && DONE_STATES.has(part.state ?? "");
    const call: ToolCall = {
      toolCallId: part.toolCallId,
      name,
      state: part.state ?? "unknown",
      input: part.input,
      output: part.output,
      errorText: part.errorText,
    };

    const existing = byKey.get(key);
    if (existing) {
      // Any still-running call in the group keeps the whole group pending. The
      // LATEST call's detail wins — a group of file edits should name the file
      // being edited now, not the first one it touched.
      existing.done = existing.done && done;
      existing.detail = described.detail ?? existing.detail;
      existing.calls.push(call);
      existing.lastOrder = index;
    } else {
      order.push(key);
      byKey.set(key, {
        key,
        label: described.title,
        detail: described.detail,
        done,
        calls: [call],
        order: index,
        lastOrder: index,
      });
    }
  });

  return order.map((key) => byKey.get(key)!);
}

export function LangyToolActivity({
  message,
  reasoningTitles,
  live = true,
  interrupted = false,
  endsTheTurn = true,
}: {
  message: UIMessage;
  /**
   * The turn's folded reasoning-summary headlines (logic/langyReasoningTitles): the
   * model's thinking steps between tool calls.
   */
  reasoningTitles?: string[];
  /** @see LangyActivityParts */
  live?: boolean;
  /** @see LangyActivityParts */
  interrupted?: boolean;
  /** @see LangyActivityParts */
  endsTheTurn?: boolean;
}) {
  return (
    <LangyActivityParts
      parts={message.parts}
      reasoningTitles={reasoningTitles}
      live={live}
      interrupted={interrupted}
      endsTheTurn={endsTheTurn}
    />
  );
}

/**
 * Render a set of tool parts as activity — the reusable spine shared by a whole message
 * (LangyToolActivity) and one plan step's attributed calls (LangyPlanCard).
 */
export function LangyActivityParts({
  parts,
  reasoningTitles = [],
  live = true,
  interrupted = false,
  endsTheTurn = true,
}: PartsView & {
  reasoningTitles?: string[];
  live?: boolean;
  /** The reader pressed Stop. A stopped turn asks nothing of them, so failures stay folded. */
  interrupted?: boolean;
  /**
   * Nothing in the turn comes after these parts. A run holds only its own parts, so it
   * cannot see a later run; the caller can. See {@link keepsItsCard}.
   */
  endsTheTurn?: boolean;
}) {
  const [devMode] = useLangyDevMode();
  const turnProgress = useLangyStore((state) => state.turnProgress);
  const turnProgressSample = useLangyStore((state) => state.turnProgressSample);
  const turnPhase = useLangyStore((state) => state.turnPhase);
  const awaitingApproval = useLangyAwaitingApproval();
  const view: PartsView = { parts };
  const groups = toActivityGroups(view);
  const runningGroups = groups.filter((group) => !group.done);
  const allCompletedGroups = groups.filter((group) => group.done);
  const capabilityCalls = toCapabilityCalls(view);
  const capabilityBatches = batchCapabilityCalls(capabilityCalls);
  const pending = toPendingCapabilities(view);
  const failures = toFailedToolCalls(view);
  const nothingToShow =
    groups.length === 0 &&
    capabilityCalls.length === 0 &&
    pending.length === 0 &&
    failures.length === 0;
  if (nothingToShow) {
    return null;
  }

  const busy = runningGroups.length > 0 || pending.length > 0;
  const heldGroup = heldGroupOf({
    view,
    held: turnPhase !== "idle" && !busy,
    completed: allCompletedGroups,
    later: [...capabilityCalls, ...failures],
  });
  const completedGroups = heldGroup
    ? allCompletedGroups.filter((group) => group !== heldGroup)
    : allCompletedGroups;
  const { failureCards, foldedFailures } = partitionFailures({
    failures,
    live,
    interrupted,
    lastStep: endsTheTurn ? lastStepIndex(view) : -1,
  });
  const heldFailure = heldFailureOf({
    view,
    held: live && !interrupted && !busy,
    folded: foldedFailures,
    later: [
      ...allCompletedGroups.map((group) => ({ order: group.lastOrder })),
      ...capabilityCalls,
      ...failureCards,
    ],
  });
  const receiptFailures = heldFailure
    ? foldedFailures.filter((failure) => failure !== heldFailure)
    : foldedFailures;
  const receiptOrders = [
    ...completedGroups.map((group) => group.order),
    ...receiptFailures.map((failure) => failure.order),
  ];

  // One ordered transcript, a stable sort on the part each block came from (see {@link Sequenced}).
  const rows: { key: string; order: number; node: ReactNode }[] = [
    ...failureCards.map(({ id, call, presentation, order }) => ({
      key: `failure:${id}`,
      order,
      node: <FailedToolCallRow call={call} presentation={presentation} devMode={devMode} />,
    })),
    ...runningGroups.map((group) => ({
      key: `running:${group.key}`,
      order: group.order,
      node: (
        <VStack align="stretch" gap={2} as="ul">
          <RunningActivityCard
            group={group}
            devMode={devMode}
            interrupted={!live}
            awaitingApproval={
              live && group.calls.some((call) => awaitingApproval.has(call.toolCallId ?? ""))
            }
          />
        </VStack>
      ),
    })),
    // Finished work has ONE shape, whatever the count.
    ...(receiptOrders.length > 0
      ? [
          {
            key: "completed-batch",
            // The receipt stands where the first step it summarises ran.
            order: Math.min(...receiptOrders),
            node: (
              <CompletedActivityBatch
                groups={completedGroups}
                heldGroups={heldGroup ? [heldGroup] : []}
                failures={receiptFailures}
                heldFailures={heldFailure ? [heldFailure] : []}
                cardSteps={capabilityCalls.length}
                runningSteps={live && !interrupted ? runningGroups.length + pending.length : 0}
                reasoningTitles={reasoningTitles}
                devMode={devMode}
              />
            ),
          },
        ]
      : []),
    ...(heldGroup
      ? [
          {
            key: `held:${heldGroup.key}`,
            order: heldGroup.lastOrder,
            node: (
              <VStack align="stretch" gap={2} as="ul">
                <LatestSettledActivityCard group={heldGroup} devMode={devMode} />
              </VStack>
            ),
          },
        ]
      : []),
    ...(heldFailure
      ? [
          {
            key: `held-failure:${heldFailure.id}`,
            order: heldFailure.order,
            node: (
              <VStack align="stretch" gap={0} as="ul">
                <FailedActivityRow failure={heldFailure} devMode={devMode} />
              </VStack>
            ),
          },
        ]
      : []),
    ...capabilityBatches.map((batch) => ({
      key: `capability:${batch.key}`,
      order: batch.order,
      node: <CapabilityBatchRow batch={batch} devMode={devMode} />,
    })),
    ...pending.map(({ id, progress, detail, command, order }, index) => ({
      key: `pending:${id}`,
      order,
      node: (
        <LangyCapabilityPendingCard
          surface={progress.surface}
          overline={progress.overline}
          headline={progress.headline}
          detail={detail}
          command={command}
          progress={index === pending.length - 1 ? turnProgress : null}
          progressSample={index === pending.length - 1 ? turnProgressSample : null}
          interrupted={!live}
        />
      ),
    })),
  ].toSorted((left, right) => left.order - right.order);

  return (
    // `role="log"` is what makes this column readable to assistive tech.
    <VStack align="stretch" gap={2} role="log" aria-label="Langy activity">
      {rows.map((row) => (
        <Fragment key={row.key}>{row.node}</Fragment>
      ))}
    </VStack>
  );
}

/**
 * While the turn is streaming, the action that finished LAST holds its ground as a settled
 * card instead of folding into the receipt the instant its output lands: the reader is
 * watching the model think about what that call returned.
 */
function heldGroupOf({
  view,
  held,
  completed,
  later,
}: {
  view: PartsView;
  held: boolean;
  completed: ActivityGroup[];
  /** Settled blocks that would supersede the group if they came after it. */
  later: Sequenced[];
}): ActivityGroup | null {
  if (!held || completed.length === 0) return null;
  const latest = completed.reduce((left, right) =>
    right.lastOrder > left.lastOrder ? right : left,
  );
  const supersededAt = Math.max(lastAnswerTextIndex(view), ...later.map((entry) => entry.order));
  return latest.lastOrder > supersededAt ? latest : null;
}

/**
 * The newest folded failure holds its ground as one quiet line, like the held success,
 * until the next step starts.
 */
function heldFailureOf({
  view,
  held,
  folded,
  later,
}: {
  view: PartsView;
  held: boolean;
  folded: FailedToolCall[];
  later: Sequenced[];
}): FailedToolCall | null {
  const newest = folded.at(-1);
  if (!held || !newest) return null;
  const supersededAt = Math.max(lastAnswerTextIndex(view), ...later.map((entry) => entry.order));
  return newest.order > supersededAt ? newest : null;
}

/** Split the failures into the cards that stay in the conversation and the receipt rows. */
function partitionFailures({
  failures,
  live,
  interrupted,
  lastStep,
}: {
  failures: FailedToolCall[];
  live: boolean;
  interrupted: boolean;
  lastStep: number;
}): { failureCards: FailedToolCall[]; foldedFailures: FailedToolCall[] } {
  const failureCards: FailedToolCall[] = [];
  const foldedFailures: FailedToolCall[] = [];
  for (const failure of failures) {
    const isLastStep = failure.order === lastStep;
    const keep = keepsItsCard({ failure, live, interrupted, isLastStep });
    (keep ? failureCards : foldedFailures).push(failure);
  }
  return { failureCards, foldedFailures };
}

/**
 * Whether a failed step stays a card in the conversation rather than a row of the receipt:
 * only when the reader has to act. A denied permission, a decision the card offers, access
 * refused or an app not connected, or the step a settled, unstopped turn ended on.
 */
function keepsItsCard({
  failure,
  live,
  interrupted,
  isLastStep,
}: {
  failure: FailedToolCall;
  live: boolean;
  interrupted: boolean;
  isLastStep: boolean;
}): boolean {
  if (failure.call.state === "output-denied") return true;
  // Not even as the step the turn ended on: the turn's connect card is that ask.
  if (isAnsweredByGitHubConnectCard(failure.presentation)) return false;
  if (readerMustAct({ presentation: failure.presentation, toolName: failure.sourceToolName }))
    return true;
  if (isReaderDecision({ call: failure.call, presentation: failure.presentation })) return true;
  if (live || interrupted) return false;
  return isLastStep;
}

/**
 * The implementation trail is one receipt, not one card per mechanism. Hover
 * previews it; click pins it open for touch/keyboard users.
 */
function CompletedActivityBatch({
  groups,
  heldGroups = [],
  failures,
  heldFailures = [],
  cardSteps = 0,
  runningSteps = 0,
  reasoningTitles = [],
  devMode,
}: {
  groups: ActivityGroup[];
  /**
   * Steps that worked but stand beside the receipt as the turn's latest card; the header
   * still counts them.
   */
  heldGroups?: ActivityGroup[];
  /** Failed steps the turn worked past, listed among the steps that worked. */
  failures: FailedToolCall[];
  /** The newest failure, standing beside the receipt as one line; the header still counts it. */
  heldFailures?: FailedToolCall[];
  /** Capability calls that rendered as their own cards: steps that worked, outside the receipt. */
  cardSteps?: number;
  /** Steps still running: not failed, so the turn is not all failures yet. */
  runningSteps?: number;
  /** The turn's folded thinking steps — rows of the receipt, expanded only. */
  reasoningTitles?: string[];
  devMode: boolean;
}) {
  // The receipt is an index, not a hover-only disclosure. Keep every action
  // visible by default so a seven-step dataset/evaluation flow cannot look like
  // it silently skipped three calls on touchscreens or keyboard navigation.
  const [open, setOpen] = useState(true);
  const pinned = useRef(false);
  const closeTimer = useRef<number | undefined>(undefined);
  const pauseClose = () => window.clearTimeout(closeTimer.current);
  const scheduleClose = () => {
    pauseClose();
    closeTimer.current = window.setTimeout(() => {
      if (!pinned.current) setOpen(false);
    }, 2200);
  };
  useEffect(() => {
    scheduleClose();
    return pauseClose;
  }, []);
  // A pointer passing over only pauses the close; a click or focus means it is being read.
  const pin = () => {
    pinned.current = true;
    pauseClose();
  };
  const failedCount = failures.length + heldFailures.length;
  const worked = [...groups, ...heldGroups];
  const callCount = worked.reduce(
    (count, group) => count + group.calls.length,
    failedCount + cardSteps,
  );
  const steps = [
    ...groups.map((group) => ({
      order: group.order,
      node: <CompletedActivityRow key={`group:${group.key}`} group={group} devMode={devMode} />,
    })),
    ...failures.map((failure) => ({
      order: failure.order,
      node: <FailedActivityRow key={`failure:${failure.id}`} failure={failure} devMode={devMode} />,
    })),
  ].toSorted((left, right) => left.order - right.order);

  return (
    // The summary is the CARD; the steps it summarises hang beneath it. A
    // border wrapping both was tried and reverted — the receipt reads better
    // as a compact row you can expand than as a box that grows a list inside
    // itself.
    <VStack
      align="stretch"
      gap={2}
      onPointerEnter={pauseClose}
      onPointerLeave={scheduleClose}
      onFocusCapture={pin}
      onClickCapture={pin}
    >
      <chakra.button
        type="button"
        width="full"
        paddingX={3}
        paddingY={2.5}
        borderWidth="1px"
        borderColor="border.muted"
        borderRadius="langyCard"
        background="bg.subtle"
        textAlign="left"
        cursor="pointer"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        _hover={{ borderColor: "border.emphasized" }}
      >
        <ReceiptHeader
          actionCount={worked.length + cardSteps}
          runningCount={runningSteps}
          callCount={callCount}
          failedCount={failedCount}
          open={open}
        />
      </chakra.button>
      {open ? (
        <VStack
          align="stretch"
          gap={0}
          paddingRight={3}
          paddingLeft={3}
          paddingY={1}
          marginLeft={3}
          borderLeftWidth="1px"
          borderColor="border.muted"
          as="ul"
          aria-label="Finished steps"
        >
          {steps.map((step) => step.node)}
          {/* The thinking steps the model narrated between calls — part of the
              turn's process record, so they live in the same receipt as the
              actions they punctuated, quieter (they claim thought, not work). */}
          {reasoningTitles.map((title, index) => (
            <Text
              key={`thought-${index}`}
              as="li"
              textStyle="xs"
              color="fg.subtle"
              fontStyle="italic"
              paddingY={1.5}
              truncate
              title={title}
            >
              {title}
            </Text>
          ))}
        </VStack>
      ) : null}
    </VStack>
  );
}

/**
 * The receipt's summary line. Failures are counted in the same quiet grey as the calls,
 * never red; a receipt of only failures says so and drops the green check.
 */
function ReceiptHeader({
  actionCount,
  runningCount,
  callCount,
  failedCount,
  open,
}: {
  actionCount: number;
  runningCount: number;
  callCount: number;
  failedCount: number;
  open: boolean;
}) {
  const plural = (count: number) => (count === 1 ? "action" : "actions");
  const allFailed = actionCount === 0 && runningCount === 0;
  const title = (() => {
    if (allFailed) return `${failedCount} ${plural(failedCount)} failed`;
    if (actionCount === 0) return "Working";
    return `${actionCount} ${plural(actionCount)} completed`;
  })();
  const calls = `${callCount} ${callCount === 1 ? "tool call" : "tool calls"}`;
  return (
    <HStack gap={2}>
      <Box color={actionCount === 0 ? "fg.subtle" : "green.fg"} display="flex" flexShrink={0}>
        {actionCount === 0 ? <AlertCircle size={11} aria-hidden="true" /> : <Check size={11} />}
      </Box>
      <Text textStyle="xs" fontWeight="560" color="fg" flex={1} truncate>
        {title}
      </Text>
      {allFailed ? null : (
        <Text textStyle="2xs" color="fg.subtle">
          {failedCount > 0 ? `${calls}, ${failedCount} failed` : calls}
        </Text>
      )}
      <Box
        color="fg.subtle"
        display="flex"
        transform={open ? "rotate(90deg)" : undefined}
        transition="transform 150ms ease"
      >
        <ChevronRight size={12} />
      </Box>
    </HStack>
  );
}

/**
 * One finished step inside the receipt.
 */
function CompletedActivityRow({ group, devMode }: { group: ActivityGroup; devMode: boolean }) {
  // The receipt names what ran; the result is what the model actually read,
  // and "why did it conclude that?" is unanswerable without it. Only rows
  // with a recorded result open — an empty disclosure would promise
  // something the record does not hold.
  const callsWithResult = group.calls.filter((call) => toolResultText(call) !== null);

  return (
    <ReceiptRow
      label={<ReceiptRowLabel color="fg">{completedActivityLabel(group.label)}</ReceiptRowLabel>}
      detail={group.detail}
      opened={
        callsWithResult.length > 0
          ? callsWithResult.map((call, index) => (
              <OpenedToolCall key={call.toolCallId ?? index} call={call} />
            ))
          : null
      }
      rawCalls={group.calls}
      devMode={devMode}
    />
  );
}

/**
 * A failed step inside the receipt: the same past-tense line as a step that worked,
 * tagged "failed", opening into the command, its error text and the links it carries.
 */
function FailedActivityRow({ failure, devMode }: { failure: FailedToolCall; devMode: boolean }) {
  const { call, presentation } = failure;
  const described = describeToolCall({ name: call.name, input: call.input });
  const { message, detail } = presentation;
  // Langy's own key or the sandbox's gh failing prints login steps; dev mode's raw data has them.
  const hidesOutput =
    isSandboxCredentialFault({ presentation, toolName: failure.sourceToolName }) ||
    isAnsweredByGitHubConnectCard(presentation);
  // Copy the raw block already carries (a plain error's own text) is not said twice. The block
  // shows the failure without colour codes, so it agrees with the presentation's raw.
  const raw = presentation.raw ?? toolResultText(call) ?? "";
  const messageIsNew = !raw.includes(message);
  const detailIsNew = detail === undefined || !raw.includes(detail);
  const explainsBeyondRaw = messageIsNew && detailIsNew;

  return (
    <ReceiptRow
      label={
        <Box as="span" display="flex" alignItems="center" gap={1.5} flex={1} minWidth={0}>
          <ReceiptRowLabel color="fg.muted">
            {completedActivityLabel(described.title)}
          </ReceiptRowLabel>
          <Text as="span" textStyle="2xs" color="fg.subtle" flexShrink={0}>
            failed
          </Text>
        </Box>
      }
      detail={described.detail}
      opened={
        <>
          {explainsBeyondRaw || hidesOutput ? (
            <Text textStyle="2xs" color="fg.muted">
              {presentation.message}
              {presentation.detail ? ` ${presentation.detail}` : ""}
            </Text>
          ) : null}
          <OpenedToolCall call={call} showResult={!hidesOutput} />
          {presentation.code ? <LangyFailureReference code={presentation.code} /> : null}
          {hasToolErrorActions(presentation) ? (
            <LangyToolErrorActions presentation={presentation} />
          ) : null}
        </>
      }
      rawCalls={[call]}
      devMode={devMode}
    />
  );
}

/**
 * The label of a receipt row. A span, not the default paragraph: the disclosure wraps it
 * in a native <button>, which may hold phrasing content only.
 */
function ReceiptRowLabel({ color, children }: { color: string; children: ReactNode }) {
  return (
    <Text
      as="span"
      display="block"
      textStyle="xs"
      color={color}
      fontWeight="520"
      flex={1}
      // Without this the label wraps to a second line and the row grows,
      // while the detail beside it truncates.
      minWidth={0}
      truncate
    >
      {children}
    </Text>
  );
}

/**
 * The shell every receipt row shares: the label and its mono detail, opening into what the
 * step returned when there is anything to open, and dev mode's raw payload beside it.
 */
function ReceiptRow({
  label,
  detail,
  opened,
  rawCalls,
  devMode,
}: {
  label: ReactNode;
  detail?: string;
  /** What opening the row shows; null when the record holds nothing to show. */
  opened: ReactNode | null;
  rawCalls: ToolCall[];
  devMode: boolean;
}) {
  const [jsonOpen, setJsonOpen] = useState(false);
  const [resultOpen, setResultOpen] = useState(false);
  const detailText = detail ? (
    <Text
      as="span"
      display="block"
      textStyle="2xs"
      color="fg.subtle"
      fontFamily="mono"
      maxWidth="52%"
      truncate
    >
      {detail}
    </Text>
  ) : null;

  return (
    <VStack align="stretch" gap={1} as="li">
      <HStack gap={2} paddingY={1.5}>
        {opened ? (
          <ResultDisclosureButton
            isExpanded={resultOpen}
            onToggle={() => setResultOpen((value) => !value)}
          >
            {label}
            {/* The truncated command gives way to the full one below it. */}
            {resultOpen ? null : detailText}
          </ResultDisclosureButton>
        ) : (
          <>
            {label}
            {detailText}
          </>
        )}
        {devMode ? (
          <RawDataToggle isOpen={jsonOpen} onToggle={() => setJsonOpen((value) => !value)} />
        ) : null}
      </HStack>
      {opened && resultOpen ? (
        <VStack align="stretch" gap={1.5} paddingBottom={1.5}>
          {opened}
        </VStack>
      ) : null}
      {devMode && jsonOpen ? (
        <VStack align="stretch" gap={1} paddingBottom={1.5}>
          {rawCalls.map((call, index) => (
            <RawCallJson key={call.toolCallId ?? index} call={call} />
          ))}
        </VStack>
      ) : null}
    </VStack>
  );
}

/**
 * The label half of a finished row, made to open. The devMode raw-JSON toggle
 * sits beside it as its own button, so the disclosure covers only this half —
 * a button inside a button is not a thing.
 */
function ResultDisclosureButton({
  isExpanded,
  onToggle,
  children,
}: {
  isExpanded: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  return (
    <chakra.button
      type="button"
      display="flex"
      alignItems="center"
      gap={2}
      flex={1}
      minWidth={0}
      textAlign="left"
      cursor="pointer"
      aria-expanded={isExpanded}
      onClick={onToggle}
      _focusVisible={{
        outline: "2px solid",
        outlineColor: "orange.solid",
        outlineOffset: "2px",
        borderRadius: "4px",
      }}
    >
      {children}
      <Box
        as="span"
        color="fg.subtle"
        transition="transform 0.18s ease"
        transform={isExpanded ? "rotate(90deg)" : undefined}
        flexShrink={0}
        display="flex"
      >
        <ChevronRight size={12} />
      </Box>
    </chakra.button>
  );
}

/** Dev mode's raw-payload toggle for one finished row. */
function RawDataToggle({ isOpen, onToggle }: { isOpen: boolean; onToggle: () => void }) {
  const label = isOpen ? "Hide raw data" : "Show raw data";
  return (
    <Tooltip content={label} showArrow>
      <IconButton
        size="2xs"
        variant="ghost"
        color={isOpen ? "orange.solid" : "fg.subtle"}
        aria-label={label}
        aria-expanded={isOpen}
        onClick={onToggle}
      >
        <Braces size={12} />
      </IconButton>
    </Tooltip>
  );
}

/**
 * What one finished call returned, as the model read it. A failed call's result IS its
 * error text. Null when the record kept no result at all — the caller uses that to
 * withhold the disclosure, not to render "nothing".
 */
function toolResultText(call: ToolCall): string | null {
  const text = readToolResultText(call);
  return text === null ? null : text.replace(ANSI_COLOUR, "");
}

/** Terminal colour codes: the same strip the failure presentation applies to its raw text. */
const ANSI_COLOUR = /\p{Cc}\[[0-9;]*m/gu;

function readToolResultText(call: ToolCall): string | null {
  if (call.errorText) return call.errorText;
  const raw = call.output;
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string") return renderResultValue(unwrapCliEnvelope(raw));
  if (raw.trim().length === 0) return null;

  const parsed = parseWholeJson(raw);
  return parsed === undefined ? raw : renderResultValue(unwrapCliEnvelope(parsed.value));
}

/** The payload a CLI envelope carries, or the document when it is not one. */
function unwrapCliEnvelope(document: unknown): unknown {
  const envelope = cliToolResultSchema.safeParse(document);
  return envelope.success ? cliToolResultPayload(envelope.data) : document;
}

/** A result value as text: a string as it stands, anything else indented. */
function renderResultValue(value: unknown): string | null {
  if (typeof value === "string") return value.trim().length > 0 ? value : null;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

/** The value a string holds when the WHOLE string is JSON, else undefined. */
function parseWholeJson(text: string): { value: unknown } | undefined {
  try {
    return { value: JSON.parse(text) as unknown };
  } catch {
    return undefined;
  }
}

/**
 * One finished call, opened: what ran, and then what came back.
 */
function OpenedToolCall({ call, showResult = true }: { call: ToolCall; showResult?: boolean }) {
  const command = commandOf(call.input);
  return (
    <VStack align="stretch" gap={1}>
      {command ? (
        <Text textStyle="2xs" fontFamily="mono" color="fg.subtle" wordBreak="break-all">
          $ {command}
        </Text>
      ) : null}
      {showResult ? <ToolResultBlock call={call} /> : null}
    </VStack>
  );
}

function ToolResultBlock({ call }: { call: ToolCall }) {
  return (
    <Box
      as="pre"
      textStyle="2xs"
      fontFamily="mono"
      color="fg.muted"
      background="bg.muted"
      borderWidth="1px"
      borderStyle="solid"
      borderColor="border.muted"
      borderRadius="sm"
      padding={2}
      margin={0}
      maxHeight="240px"
      overflowY="auto"
      overflowX="auto"
      whiteSpace="pre-wrap"
      wordBreak="break-word"
    >
      {toolResultText(call)}
    </Box>
  );
}

type CapabilityCallEntry = ReturnType<typeof toCapabilityCalls>[number];
type CapabilityBatch = {
  key: string;
  entries: CapabilityCallEntry[];
  label: string;
  /** @see Sequenced */
  order: number;
};

/**
 * Repeated capability calls are one piece of work, not a deck of cards. Group
 * them by semantic result (surface + tone + noun); the receipt stays compact
 * and the original cards remain one click away for inspection.
 */
function batchCapabilityCalls(entries: CapabilityCallEntry[]): CapabilityBatch[] {
  const order: string[] = [];
  const batches = new Map<string, CapabilityBatch>();
  for (const entry of entries) {
    const descriptor = resolveCapability(entry.call.name);
    const key = descriptor
      ? `${descriptor.surface}:${descriptor.tone}:${descriptor.noun.plural}`
      : entry.id;
    const existing = batches.get(key);
    if (existing) {
      existing.entries.push(entry);
      existing.label = capabilityBatchLabel(descriptor, existing.entries.length);
      continue;
    }
    order.push(key);
    batches.set(key, {
      key,
      entries: [entry],
      label: capabilityBatchLabel(descriptor, 1),
      order: entry.order,
    });
  }
  return order.map((key) => batches.get(key)!);
}

function capabilityBatchLabel(
  descriptor: ReturnType<typeof resolveCapability>,
  count: number,
): string {
  if (!descriptor) return count === 1 ? "Tool result" : `${count} tool results`;
  const noun = count === 1 ? descriptor.noun.singular : descriptor.noun.plural;
  switch (descriptor.tone) {
    case "created":
      return `Created ${count} ${noun}`;
    case "updated":
      return `Updated ${count} ${noun}`;
    case "removed":
      return `Removed ${count} ${noun}`;
    case "read":
    default:
      return count === 1 ? `Read ${noun}` : `Checked ${noun} ${count} times`;
  }
}

function CapabilityBatchRow({ batch, devMode }: { batch: CapabilityBatch; devMode: boolean }) {
  const isBatched = batch.entries.length > 1;
  const [open, setOpen] = useState(true);
  const userToggled = useRef(false);
  // Only arm the auto-collapse once this row actually renders the batch UI.
  useEffect(() => {
    if (!isBatched) return;
    const timer = window.setTimeout(() => {
      if (!userToggled.current) setOpen(false);
    }, 2200);
    return () => window.clearTimeout(timer);
  }, [isBatched]);
  if (!isBatched) {
    const entry = batch.entries[0]!;
    return <CapabilityCardRow call={entry.call} devMode={devMode} />;
  }

  return (
    <VStack align="stretch" gap={2}>
      <chakra.button
        type="button"
        width="full"
        paddingX={3}
        paddingY={2.5}
        borderWidth="1px"
        borderColor="border.muted"
        borderRadius="langyCard"
        background="bg.subtle"
        textAlign="left"
        cursor="pointer"
        aria-expanded={open}
        onClick={() => {
          userToggled.current = true;
          setOpen((value) => !value);
        }}
        _hover={{ borderColor: "border.emphasized" }}
      >
        <HStack gap={2}>
          <Box color="green.fg" display="flex" flexShrink={0}>
            <Layers3 size={12} />
          </Box>
          <Text textStyle="xs" fontWeight="560" color="fg" flex={1} truncate>
            {batch.label}
          </Text>
          <Box
            color="fg.subtle"
            display="flex"
            transform={open ? "rotate(90deg)" : undefined}
            transition="transform 150ms ease"
          >
            <ChevronRight size={12} />
          </Box>
        </HStack>
      </chakra.button>
      {open ? (
        <VStack align="stretch" gap={2} paddingLeft={2}>
          {batch.entries.map((entry) => (
            <CapabilityCardRow key={entry.id} call={entry.call} devMode={devMode} />
          ))}
        </VStack>
      ) : null}
    </VStack>
  );
}

function FailedToolCallRow({
  call,
  presentation,
  devMode,
}: {
  call: ToolCall;
  presentation: LangyToolErrorPresentation;
  devMode: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <VStack align="stretch" gap={1}>
      <Box position="relative">
        <LangyFailedStepCard call={call} presentation={presentation} />
        {devMode ? (
          <Box position="absolute" top={2} right={2}>
            <RawDataToggle isOpen={open} onToggle={() => setOpen((value) => !value)} />
          </Box>
        ) : null}
      </Box>
      {devMode && open ? <RawCallJson call={call} /> : null}
    </VStack>
  );
}

/**
 * One capability card, plus (in developer mode) a toggle to reveal the raw
 * tool payload behind it — the same inspect affordance the generic activity
 * rows offer, so the whole event stream stays inspectable.
 */
function CapabilityCardRow({ call, devMode }: { call: CapabilityToolCall; devMode: boolean }) {
  // Closed by default. Developer mode turning ON is not a request to see
  // every payload at once — it is a request for the AFFORDANCE. Defaulting
  // open buried each card under its own JSON dump.
  const [open, setOpen] = useState(false);
  return (
    <VStack align="stretch" gap={1}>
      <Box position="relative">
        <LangyCapabilityRenderer call={call} />
        {devMode ? (
          <Box position="absolute" top={2} right={2}>
            <Tooltip content={open ? "Hide raw data" : "Show raw data"} showArrow>
              <IconButton
                size="2xs"
                variant="ghost"
                color={open ? "orange.solid" : "fg.subtle"}
                aria-label={open ? "Hide raw data" : "Show raw data"}
                aria-expanded={open}
                onClick={() => setOpen((v) => !v)}
              >
                <Braces size={12} />
              </IconButton>
            </Tooltip>
          </Box>
        ) : null}
      </Box>
      {devMode && open ? (
        <RawCallJson
          call={{
            name: call.name,
            state: call.state,
            input: call.input,
            output: call.output,
          }}
        />
      ) : null}
    </VStack>
  );
}

/** The distinct tool names in a group, as the card's mono overline. */
function groupToolNames(group: ActivityGroup): string {
  const seen: string[] = [];
  for (const call of group.calls) {
    if (!seen.includes(call.name)) seen.push(call.name);
  }
  return seen.slice(0, 3).join(" · ");
}

/**
 * The card's overline: a CATEGORY, not a tool name.
 */
function groupCategory(group: ActivityGroup): string {
  const [head] = group.key.split(":");
  switch (head) {
    case "skill":
      return "Skill";
    case "github":
      return "GitHub";
    case "shell":
      return "Command";
    case "files":
      return "Files";
    case "web":
      return "Web";
    case "plan":
      return "Plan";
    case "task":
      return "Task";
    default:
      // `tool:<name>` — an unmapped tool. Its own name is the honest category.
      return groupToolNames(group);
  }
}

/** A text part that says something: the turn's own answer prose. */
function isAnswerText(part: unknown): boolean {
  const candidate = part as { type?: string; text?: string } | null;
  return (
    candidate?.type === "text" &&
    typeof candidate.text === "string" &&
    candidate.text.trim().length > 0
  );
}

/** The index of the last answer text in the parts, or -1. */
function lastAnswerTextIndex(view: PartsView): number {
  return view.parts.findLastIndex(isAnswerText);
}

/** The index of the last step the parts took, a tool call or answer text, or -1. */
function lastStepIndex(view: PartsView): number {
  return view.parts.findLastIndex(
    (part) => isAnswerText(part) || partToolName(part as ToolPartLike) !== undefined,
  );
}

/**
 * The action that just finished, still on the table.
 */
function LatestSettledActivityCard({ group, devMode }: { group: ActivityGroup; devMode: boolean }) {
  const [jsonOpen, setJsonOpen] = useState(false);
  const [resultOpen, setResultOpen] = useState(false);
  const detail = group.detail;
  // The same disclosure the receipt row carries: the reader is watching the
  // model think about what this call returned, so what it returned has to be
  // readable here too, not only after the card folds into the receipt.
  const callsWithResult = group.calls.filter((call) => toolResultText(call) !== null);

  return (
    <VStack
      align="stretch"
      gap={2}
      as="li"
      borderWidth="1px"
      borderStyle="solid"
      borderColor="border.muted"
      borderRadius="langyCard"
      background="bg.subtle"
      boxShadow="langyCard"
      paddingX="15px"
      paddingY="3"
    >
      <HStack gap={1.5} align="center">
        <Box color="green.fg" display="flex" flexShrink={0}>
          <Check size={11} />
        </Box>
        <Text
          textStyle="2xs"
          fontWeight="500"
          letterSpacing="0.03em"
          textTransform="uppercase"
          color="fg.subtle"
          truncate
          flex={1}
          minWidth={0}
        >
          {groupCategory(group)}
        </Text>
        {devMode ? (
          <RawDataToggle isOpen={jsonOpen} onToggle={() => setJsonOpen((value) => !value)} />
        ) : null}
      </HStack>

      {callsWithResult.length > 0 ? (
        <ResultDisclosureButton
          isExpanded={resultOpen}
          onToggle={() => setResultOpen((value) => !value)}
        >
          {/* The truncated command gives way to the full one below it. */}
          <SettledActivityLabel label={group.label} detail={resultOpen ? undefined : detail} />
        </ResultDisclosureButton>
      ) : (
        <SettledActivityLabel label={group.label} detail={detail} />
      )}

      {resultOpen ? (
        <VStack align="stretch" gap={1.5}>
          {callsWithResult.map((call, index) => (
            <OpenedToolCall key={call.toolCallId ?? index} call={call} />
          ))}
        </VStack>
      ) : null}

      {devMode && jsonOpen ? (
        <VStack align="stretch" gap={1}>
          {group.calls.map((call, index) => (
            <RawCallJson key={call.toolCallId ?? index} call={call} />
          ))}
        </VStack>
      ) : null}
    </VStack>
  );
}

/**
 * The held card's headline and its mono detail line, as one block.
 */
function SettledActivityLabel({ label, detail }: { label: string; detail?: string }) {
  return (
    <Box
      as="span"
      display="flex"
      flexDirection="column"
      alignItems="stretch"
      gap={2}
      flex={1}
      minWidth={0}
    >
      <Box as="span" textStyle="sm" fontWeight="640" lineHeight="1.3">
        {completedActivityLabel(label)}
      </Box>
      {detail ? (
        <Text
          as="span"
          display="block"
          textStyle="2xs"
          fontFamily="mono"
          color="fg.subtle"
          truncate
        >
          {detail}
        </Text>
      ) : null}
    </Box>
  );
}

function RunningActivityCard({
  group,
  devMode,
  interrupted = false,
  awaitingApproval = false,
}: {
  group: ActivityGroup;
  devMode: boolean;
  /** A permission ask holds this call, so it waits on the reader instead of running. */
  awaitingApproval?: boolean;
  /**
   * The turn ended while this call was still open — the user stopped it, or it
   * died. The card keeps the work it named and drops every claim of activity:
   * no pulse, no shimmer, no trailing ellipsis, and it says what happened.
   */
  interrupted?: boolean;
}) {
  const reduce = useReducedMotion();
  // The raw payload has its OWN toggle. It used to ride a card-expansion state,
  // which meant developer mode showed the JSON on every expanded card without
  // the `{}` ever being clicked. Closed until asked, every time.
  const [jsonOpen, setJsonOpen] = useState(false);
  const detail = group.detail;
  const shimmer =
    reduce || interrupted
      ? { ...langyThinkingShimmerStyles, animation: "none" }
      : langyThinkingShimmerStyles;
  const label = runningCardLabel({ label: group.label, interrupted, awaitingApproval });

  return (
    <VStack
      align="stretch"
      gap={2}
      as="li"
      borderWidth="1px"
      borderStyle="solid"
      borderColor="border.muted"
      borderRadius="langyCard"
      background="bg.subtle"
      boxShadow="langyCard"
      paddingX="15px"
      paddingY="3"
    >
      <RunningActivityHeader
        category={groupCategory(group)}
        live={!interrupted && !reduce}
        muted={interrupted}
        devMode={devMode}
        jsonOpen={jsonOpen}
        onToggleJson={() => setJsonOpen((v) => !v)}
      />

      <Box
        textStyle="sm"
        fontWeight="640"
        lineHeight="1.3"
        color={interrupted ? "fg.muted" : undefined}
        css={interrupted || awaitingApproval ? undefined : shimmer}
      >
        {label}
      </Box>

      {detail ? (
        <Text textStyle="2xs" fontFamily="mono" color="fg.subtle" truncate>
          {detail}
        </Text>
      ) : null}

      {interrupted ? <LangyInterruptedNote /> : null}

      {devMode && jsonOpen ? (
        <VStack align="stretch" gap={1}>
          {group.calls.map((call, index) => (
            <RawCallJson key={call.toolCallId ?? index} call={call} />
          ))}
        </VStack>
      ) : null}
    </VStack>
  );
}

/** What a running card says: the work, the wait it is held on, or plain once the turn ended. */
function runningCardLabel({
  label,
  interrupted,
  awaitingApproval,
}: {
  label: string;
  interrupted: boolean;
  awaitingApproval: boolean;
}): string {
  if (interrupted) return label;
  if (awaitingApproval) return "Waiting for your approval";
  return `${label}…`;
}

/** The card's top row: the state dot, what kind of work it is, the raw toggle. */
function RunningActivityHeader({
  category,
  live,
  muted,
  devMode,
  jsonOpen,
  onToggleJson,
}: {
  category: string;
  /** The dot pulses. False for reduced motion and for an interrupted card. */
  live: boolean;
  /** The work is over, so the dot drops to a quiet grey. */
  muted: boolean;
  devMode: boolean;
  jsonOpen: boolean;
  onToggleJson: () => void;
}) {
  return (
    <HStack gap={1.5} align="center">
      <Box
        width="6px"
        height="6px"
        borderRadius="full"
        background={muted ? "fg.subtle" : "orange.solid"}
        opacity={muted ? 0.6 : 1}
        flexShrink={0}
        css={live ? { animation: `${dotPulse} 1.4s ease-in-out infinite` } : undefined}
      />
      <Text
        textStyle="2xs"
        fontWeight="500"
        letterSpacing="0.03em"
        textTransform="uppercase"
        color="fg.subtle"
        truncate
        flex={1}
        minWidth={0}
      >
        {category}
      </Text>
      {devMode ? (
        <Tooltip content={jsonOpen ? "Hide raw data" : "Show raw data"} showArrow>
          <IconButton
            size="2xs"
            variant="ghost"
            color={jsonOpen ? "orange.solid" : "fg.subtle"}
            aria-label={jsonOpen ? "Hide raw data" : "Show raw data"}
            aria-expanded={jsonOpen}
            onClick={onToggleJson}
          >
            <Braces size={12} />
          </IconButton>
        </Tooltip>
      ) : null}
    </HStack>
  );
}

function completedActivityLabel(label: string): string {
  const replacements: [RegExp, string][] = [
    [/^Running\b/i, "Ran"],
    [/^Reading\b/i, "Read"],
    [/^Writing\b/i, "Wrote"],
    [/^Editing\b/i, "Edited"],
    [/^Searching\b/i, "Searched"],
    [/^Using\b/i, "Used"],
    [/^Cloning\b/i, "Cloned"],
    [/^Creating\b/i, "Created"],
    [/^Committing\b/i, "Committed"],
    [/^Pushing\b/i, "Pushed"],
    [/^Opening\b/i, "Opened"],
    [/^Applying\b/i, "Applied"],
    [/^Looking\b/i, "Looked"],
  ];
  for (const [pattern, replacement] of replacements) {
    if (pattern.test(label)) return label.replace(pattern, replacement);
  }
  return label;
}

function RawCallJson({ call }: { call: ToolCall }) {
  return (
    <Box
      as="pre"
      textStyle="2xs"
      fontFamily="mono"
      color="fg.muted"
      background="bg.muted"
      borderWidth="1px"
      borderStyle="solid"
      borderColor="border.muted"
      borderRadius="sm"
      padding={2}
      margin={0}
      overflowX="auto"
      whiteSpace="pre-wrap"
      wordBreak="break-word"
    >
      {stringifyCall(call)}
    </Box>
  );
}

function stringifyCall(call: ToolCall): string {
  const payload: Record<string, unknown> = {
    tool: call.name,
    state: call.state,
  };
  if (call.input !== undefined) payload.input = call.input;
  if (call.output !== undefined) payload.output = call.output;
  if (call.errorText) payload.error = call.errorText;
  try {
    return JSON.stringify(payload, null, 2);
  } catch {
    return `{ "tool": ${JSON.stringify(call.name)}, "state": ${JSON.stringify(call.state)} }`;
  }
}

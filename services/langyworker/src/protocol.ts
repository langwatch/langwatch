/**
 * The langy-worker wire protocol, both directions. See PROTOCOL.md for the
 * contract prose; this module is its typed form plus the bounding helpers.
 */

export const PROTOCOL_VERSION = 1;

/** Per-field cap. The canonical 8KB reduction happens on the Go side. */
export const MAX_FIELD_BYTES = 1024 * 1024;
export const TRUNCATION_MARKER = "\n[truncated by langy-worker]";

// ---- manager -> wrapper -------------------------------------------------

export type TurnCommand = {
  type: "turn";
  turnId: string;
  prompt: string;
  system?: string;
  resumeToken?: string;
  /** Base64 image bytes (no data: prefix) for the turn's first prompt, validated by the manager. */
  images?: TurnImage[];
};

export type TurnImage = { name?: string; mediaType: string; data: string };

export type AbortCommand = { type: "abort"; turnId: string };
/**
 * A message for the named turn while it runs: handed in before the turn's
 * next model call, or queued for after the run when that turn is not streaming.
 */
export type SteerCommand = { type: "steer"; turnId: string; text: string };
export type ShutdownImminentCommand = { type: "shutdown_imminent"; deadlineMs: number };
export type PingCommand = { type: "ping" };

export type ManagerCommand =
  | TurnCommand
  | AbortCommand
  | SteerCommand
  | ShutdownImminentCommand
  | PingCommand;

type CommandFields = Record<string, unknown>;

function parseTurn(cmd: CommandFields): TurnCommand | undefined {
  if (typeof cmd.turnId !== "string" || cmd.turnId === "" || typeof cmd.prompt !== "string") {
    return undefined;
  }
  return {
    type: "turn",
    turnId: cmd.turnId,
    prompt: cmd.prompt,
    ...(typeof cmd.system === "string" ? { system: cmd.system } : {}),
    ...(typeof cmd.resumeToken === "string" ? { resumeToken: cmd.resumeToken } : {}),
    ...imagesField(cmd.images),
  };
}

function parseAbort(cmd: CommandFields): AbortCommand | undefined {
  if (typeof cmd.turnId !== "string") return undefined;
  return { type: "abort", turnId: cmd.turnId };
}

function parseSteer(cmd: CommandFields): SteerCommand | undefined {
  if (typeof cmd.turnId !== "string" || cmd.turnId === "") return undefined;
  if (typeof cmd.text !== "string" || cmd.text.trim() === "") return undefined;
  return { type: "steer", turnId: cmd.turnId, text: cmd.text };
}

function parseShutdownImminent(cmd: CommandFields): ShutdownImminentCommand {
  return {
    type: "shutdown_imminent",
    deadlineMs: typeof cmd.deadlineMs === "number" ? cmd.deadlineMs : 0,
  };
}

/** One parser per command type; a type not listed here is unknown. */
type CommandParser = (cmd: CommandFields) => ManagerCommand | undefined;

const COMMAND_PARSERS: Record<ManagerCommand["type"], CommandParser> = {
  turn: parseTurn,
  abort: parseAbort,
  steer: parseSteer,
  shutdown_imminent: parseShutdownImminent,
  ping: () => ({ type: "ping" }),
};

function isCommandType(type: unknown): type is ManagerCommand["type"] {
  return typeof type === "string" && Object.hasOwn(COMMAND_PARSERS, type);
}

/**
 * Parse one stdin line into a command. Returns undefined for unparseable or
 * unknown lines (the caller warns on stderr and moves on; a bad line must
 * never take the worker down).
 */
export function parseCommand(line: string): ManagerCommand | undefined {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null) return undefined;
  const cmd = value as CommandFields;
  return isCommandType(cmd.type) ? COMMAND_PARSERS[cmd.type](cmd) : undefined;
}

/** Keeps only well-formed images; a malformed entry is dropped, never fatal to the turn. */
function imagesField(value: unknown): { images?: TurnImage[] } {
  if (!Array.isArray(value)) return {};
  const images: TurnImage[] = [];
  for (const item of value) {
    if (typeof item !== "object" || item === null) continue;
    const { name, mediaType, data } = item as Record<string, unknown>;
    if (typeof mediaType !== "string" || !mediaType.startsWith("image/")) continue;
    if (typeof data !== "string" || data === "") continue;
    images.push({ ...(typeof name === "string" ? { name } : {}), mediaType, data });
  }
  return images.length > 0 ? { images } : {};
}

// ---- wrapper -> manager -------------------------------------------------

/**
 * `resumed`: the worker continued a persisted session (see session.ts); an
 * absent field reads as false, so an older worker keeps the seed path.
 */
export type ReadyEvent = { type: "ready"; protocol: number; resumed: boolean };
export type PongEvent = { type: "pong" };
export type TurnStartedEvent = { type: "turn_started"; turnId: string };
export type DeltaEvent = { type: "delta"; turnId: string; text: string };
export type ReasoningEvent = { type: "reasoning"; turnId: string; text: string };
export type ToolStartEvent = {
  type: "tool_start";
  turnId: string;
  id: string;
  name: string;
  input: unknown;
};
export type ToolUpdateEvent = {
  type: "tool_update";
  turnId: string;
  id: string;
  name: string;
  output?: string;
};
export type ToolEndEvent = {
  type: "tool_end";
  turnId: string;
  id: string;
  name: string;
  input: unknown;
  isError: boolean;
  output: string;
  /** The call ran on the developer's machine via local control; absent means it ran sandboxed. */
  local?: boolean;
};
export type PlanItem = { content: string; status: string };
export type PlanEvent = { type: "plan"; turnId: string; items: PlanItem[] };
export type TurnDoneEvent = {
  type: "turn_done";
  turnId: string;
  outcome: "ok" | "error" | "aborted";
  errorMessage?: string;
};
export type HandoffEvent = { type: "handoff"; turnId: string; seed: string };

/**
 * The guided turn end guard's report (guided-turn-end.ts): a continuation
 * was appended, or the guard gave up on a second bare end. `missing` names
 * what the turn owed in the guard's own words, never the model's text.
 */
export type GuidedTurnEvent = {
  type: "guided_turn";
  turnId: string;
  event: "guided_turn_continued" | "guided_turn_bare_end";
  /** 1 for the calls before any card answered inside the turn, one more per answered card. */
  segment: number;
  missing: string[];
};

/**
 * A model call failed for a transient reason and is made again after
 * `delayMs` (model-retry.ts). `attempt` counts retries from 1 up to
 * `maxAttempts`; the call that failed first is not one of them.
 */
export type RetryingEvent = {
  type: "retrying";
  turnId: string;
  attempt: number;
  maxAttempts: number;
  delayMs: number;
};

/** A retried model call answered, so the retry line the manager shows is over. */
export type RetrySettledEvent = { type: "retry_settled"; turnId: string };

export type WorkerEvent =
  | ReadyEvent
  | PongEvent
  | TurnStartedEvent
  | DeltaEvent
  | ReasoningEvent
  | ToolStartEvent
  | ToolUpdateEvent
  | ToolEndEvent
  | PlanEvent
  | GuidedTurnEvent
  | RetryingEvent
  | RetrySettledEvent
  | TurnDoneEvent
  | HandoffEvent;

export type TerminalEvent = TurnDoneEvent | HandoffEvent;

// ---- bounding -----------------------------------------------------------

/** Cap a string field at MAX_FIELD_BYTES, appending the truncation marker. */
export function boundText({
  text,
  maxBytes = MAX_FIELD_BYTES,
}: {
  text: string;
  maxBytes?: number;
}): string {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  const budget = maxBytes - Buffer.byteLength(TRUNCATION_MARKER, "utf8");
  // Below the marker's own size there is no room to say "truncated": the cap wins.
  if (budget <= 0) return truncateToBytes({ text, maxBytes });
  return truncateToBytes({ text, maxBytes: budget }) + TRUNCATION_MARKER;
}

/**
 * Cap a JSON value (tool input). Values whose serialized form fits pass
 * through untouched; oversized values are replaced by a truncated JSON string
 * carrying the marker, so the field stays valid JSON either way.
 */
export function boundJsonValue({
  value,
  maxBytes = MAX_FIELD_BYTES,
}: {
  value: unknown;
  maxBytes?: number;
}): unknown {
  let serialized: string;
  try {
    serialized = JSON.stringify(value) ?? "null";
  } catch {
    // The fallback prose is still subject to maxBytes: a cyclic value must not
    // be the one input that walks past the cap the caller asked for.
    return boundText({
      text: `[unserializable value]${TRUNCATION_MARKER}`,
      maxBytes,
    });
  }
  if (Buffer.byteLength(serialized, "utf8") <= maxBytes) return value;
  const budget = maxBytes - Buffer.byteLength(TRUNCATION_MARKER, "utf8");
  if (budget <= 0) return truncateToBytes({ text: serialized, maxBytes });
  return truncateToBytes({ text: serialized, maxBytes: budget }) + TRUNCATION_MARKER;
}

/** Byte-accurate truncation that never splits a code point. */
export function truncateToBytes({ text, maxBytes }: { text: string; maxBytes: number }): string {
  if (maxBytes <= 0) return "";
  const buffer = Buffer.from(text, "utf8");
  if (buffer.byteLength <= maxBytes) return text;
  let end = maxBytes;
  // Back off continuation bytes (0b10xxxxxx) so the cut lands on a boundary.
  while (end > 0) {
    const byte = buffer[end];
    if (byte === undefined || (byte & 0b1100_0000) !== 0b1000_0000) break;
    end--;
  }
  return buffer.subarray(0, end).toString("utf8");
}

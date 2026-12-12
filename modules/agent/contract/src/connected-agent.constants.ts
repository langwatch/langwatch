/**
 * The caps and clocks of connected agents (ADR-128), in one place.
 */

const MEBIBYTE = 1024 * 1024;

/** The envelope cap when no override is set, in mebibytes. */
export const DEFAULT_RELAY_MAX_PAYLOAD_MB = 32;

/** What a result may weigh relative to the envelope cap. */
const RESULT_CAP_RATIO = 0.5;

/** What a socket frame may weigh relative to the envelope cap. */
const FRAME_CAP_RATIO = 2;

/** The `session` value an agent keeps per conversation, in bytes. */
export const SESSION_MAX_BYTES = 64 * 1024;

/** A scenario hook's `state`, or teardown's returned object, in bytes: the session cap. */
export const STATE_MAX_BYTES = SESSION_MAX_BYTES;

/** The most lines one hook or call block may report as changed (ADR-237). */
export const HOOK_CHANGES_MAX_LINES = 50;

/** The most characters one reported change may hold. */
export const HOOK_CHANGE_MAX_LENGTH = 500;

/** What one hook or call block's changes may weigh in all, as JSON, in bytes. */
export const HOOK_CHANGES_MAX_BYTES = 16 * 1024;

/** What every call block's changes in one run may weigh together on the run record, in bytes. */
export const HOOK_CALLS_MAX_BYTES = 64 * 1024;

/** UTF-8 size without TextEncoder, which this isomorphic package's lib does not declare. */
export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (const char of text) {
    const point = char.codePointAt(0) ?? 0;
    bytes += 1 + Number(point >= 0x80) + Number(point >= 0x800) + Number(point >= 0x10000);
  }
  return bytes;
}

/** An agent's registered input schema, serialized, in bytes (ADR-226, "Schema blow-up"). */
export const INPUT_SCHEMA_MAX_BYTES = 64 * 1024;

/**
 * How deep an input schema's JSON nests, the root counted as one. A schema level costs about two
 * (`properties`, then the name), so 64 fits a 31-deep inlined zod model; pydantic hoists its
 * models to `$defs`, so stays shallow.
 */
export const INPUT_SCHEMA_MAX_DEPTH = 64;

/** Every cap that derives from the envelope cap, resolved together. */
export interface RelayPayloadCaps {
  /** The relay request body and the call envelope, in bytes. */
  envelopeBytes: number;
  /** The output plus session an instance answers with, in bytes. */
  resultBytes: number;
  /** The `session` value alone, in bytes. */
  sessionBytes: number;
  /** The `state` value alone, in bytes. */
  stateBytes: number;
  /** One WebSocket frame, in bytes; never below the envelope cap. */
  frameBytes: number;
}

/**
 * The caps for one deployment.
 */
export function relayPayloadCaps(overrideMb?: number): RelayPayloadCaps {
  const envelopeMb =
    overrideMb !== undefined && Number.isFinite(overrideMb) && overrideMb > 0
      ? overrideMb
      : DEFAULT_RELAY_MAX_PAYLOAD_MB;
  const envelopeBytes = Math.floor(envelopeMb * MEBIBYTE);
  return {
    envelopeBytes,
    resultBytes: Math.floor(envelopeBytes * RESULT_CAP_RATIO),
    sessionBytes: SESSION_MAX_BYTES,
    stateBytes: STATE_MAX_BYTES,
    frameBytes: Math.max(envelopeBytes, envelopeBytes * FRAME_CAP_RATIO),
  };
}

/** The server pings every connected socket this often. */
export const PING_INTERVAL_MS = 15_000;

/** A socket that answers no ping inside this window is gone. */
export const PONG_WAIT_MS = 10_000;

/** How long an instance stays live without a presence refresh. */
export const PRESENCE_TTL_SECONDS = 30;

/** How often presence is refreshed while the socket answers pings. */
export const PRESENCE_REFRESH_MS = 10_000;

/** The instance token an HTTP session is addressed by. */
export const INSTANCE_TOKEN_HEADER = "x-agent-instance-token";

/** How long a poll of the HTTP transport waits for a frame before it answers empty. */
export const POLL_WAIT_MS = 25_000;

/**
 * How long an HTTP session outlives its last poll. Longer than the presence
 * TTL on purpose: a process that missed a few polls reads Offline meanwhile
 * and resumes with the same token, with no second register.
 */
export const HTTP_SESSION_TTL_SECONDS = 5 * 60;

/** The per-call budget when the agent declares none. */
export const DEFAULT_CALL_TIMEOUT_MS = 120_000;

/** The per-call budget an agent can never exceed. */
export const MAX_CALL_TIMEOUT_MS = 300_000;

/** How long the first call of a thread waits for an instance to appear. */
export const FIRST_TURN_GRACE_MS = 15_000;

/** How often the dispatcher looks for an instance inside the grace. */
export const FIRST_TURN_POLL_MS = 2_000;

/** How often the dispatcher reads the result key when no nudge arrived. */
export const RESULT_POLL_MS = 1_000;

/** How long a result stays readable after the instance wrote it. */
export const RESULT_TTL_SECONDS = 60;

/** Slack added to the deadline on the envelope and pending keys. */
export const CALL_KEY_SLACK_SECONDS = 60;

/** How long a sticky pin outlives the last call of its thread. */
export const STICKY_PIN_TTL_SECONDS = 10 * 60;

/** `Agent.lastSeenAt` is written at most once per agent in this window. */
export const LAST_SEEN_WRITE_INTERVAL_MS = 60_000;

/**
 * The concurrency an instance advertises when it says nothing;
 * SDKs default to the same number.
 */
export const DEFAULT_CONCURRENCY = 10;

/** The delay a full agent asks the caller to wait before it tries again. */
export const BUSY_RETRY_AFTER_MS = 2_000;

/** The names the SDK sends on every call; never a run parameter. */
export const TURN_FIELD_NAMES = new Set([
  "messages",
  "new_messages",
  "newMessages",
  "thread_id",
  "threadId",
  "session",
  "trace_id",
  "traceId",
  "params",
]);

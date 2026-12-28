/**
 * The pure session-context vocabulary: turns a git identity plus a session
 * id into one OTLP log record, with no process/filesystem/network access.
 * Kept separate from its two callers (hook, codex harvest) for testability.
 */

import {
  SESSION_ATTRIBUTES_ATTR,
  SESSION_ATTRIBUTES_FROM_PROMPT_ATTR,
  type SessionAttributes,
  serializeSessionAttributes,
} from "./session-attributes";

/** The event every session-context record carries, on the record and as an attribute. */
export const SESSION_CONTEXT_EVENT_NAME = "langwatch.session_context";

/**
 * The instrumentation scope the record is emitted under. Deliberately a
 * langwatch name: the pipeline admits this event by its own name and scope,
 * never by imitating a vendor's instrumentation scope.
 */
export const SESSION_CONTEXT_SCOPE_NAME = "langwatch.coding_agent.hook";

/** Matches the service.name the CLI's other OTLP emitter reports. */
const SERVICE_NAME = "langwatch-cli";

/**
 * The attribute a derived title rides on. Codex generates no title of its
 * own, so the harvest names it from the transcript's first prompt; an
 * agent-generated title still outranks it.
 */
const SESSION_TITLE_ATTR = "langwatch.session.title";

/**
 * The attribute the session's OWN name rides on — the harness's own name
 * (claude's `--name`/`/rename`, codex's thread name), mirrored rather than
 * invented. The platform folds it onto the title, above derived titles.
 */
const SESSION_NAME_ATTR = "langwatch.session.name";

/**
 * The attribute that marks a session a tool ran for its own job (a summary,
 * a side question): the platform keeps its row and cost and leaves it out
 * of the Sessions list.
 */
const SESSION_AUXILIARY_ATTR = "langwatch.session.auxiliary";

/**
 * The attribute carrying the placeholder claude made up for an unnamed
 * session. It is never a name: the platform drops it from a row an older
 * hook titled with it.
 */
const SESSION_PLACEHOLDER_NAME_ATTR = "langwatch.session.placeholder_name";

/** The most of a prompt or a name that becomes a session's title. */
const MAX_PROMPT_TITLE_CHARS = 120;

/**
 * A session name as the harness reported it, trimmed and capped like the
 * derived titles. Whitespace is no name.
 */
export function normalizeSessionName(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, MAX_PROMPT_TITLE_CHARS);
}

/**
 * A session name out of a prompt's text: first line, whitespace collapsed,
 * capped. Null when empty or opening with a tag — agents inject context as
 * user turns wrapped in tags, and `<environment_context>` names nothing.
 */
export function sessionTitleFromPrompt(text: string): string | null {
  const trimmed = text.trim();
  if (trimmed === "" || trimmed.startsWith("<")) return null;
  const firstLine = trimmed.split(/\r?\n/, 1)[0] ?? "";
  const collapsed = firstLine.replace(/\s+/g, " ").trim();
  if (collapsed === "") return null;
  return collapsed.slice(0, MAX_PROMPT_TITLE_CHARS);
}

/**
 * The key a subagent's id rides on. Claude Code stamps the same key on every
 * call and tool event a subagent makes, which is what lets the platform pair
 * a declaration with the calls it covers.
 */
const SUBAGENT_ID_ATTR = "agent_id";

/** INFO, from the OTel log data model severity numbers. */
const SEVERITY_INFO = 9;

/** The repository a session is working in, as its origin remote names it. */
export interface RepositoryIdentity {
  host: string;
  owner: string;
  name: string;
}

/** The git identity of one session at one moment. */
export interface SessionContext {
  /**
   * Absent when the session ran outside any git repository. The record is
   * still worth posting then: it is what creates the session row for agents
   * whose own telemetry cannot (codex), and what carries the titles.
   */
  repository?: RepositoryIdentity;
  /** Absent on a detached HEAD. */
  branch?: string;
  /** Absent unless the checkout is a linked worktree. */
  worktree?: string;
}

/** The W3C trace context a Stop hook inherits from the live session. */
export interface TraceContext {
  traceId: string;
  spanId: string;
}

interface OtlpAnyValue {
  stringValue: string;
}

interface OtlpKeyValue {
  key: string;
  value: OtlpAnyValue;
}

interface OtlpLogRecord {
  timeUnixNano: string;
  severityNumber: number;
  severityText: string;
  eventName: string;
  attributes: OtlpKeyValue[];
  traceId?: string;
  spanId?: string;
}

/** One OTLP/HTTP JSON logs request, carrying exactly one record. */
export interface OtlpLogsPayload {
  resourceLogs: {
    resource: { attributes: OtlpKeyValue[] };
    scopeLogs: {
      scope: { name: string; version: string };
      logRecords: OtlpLogRecord[];
    }[];
  }[];
}

/** A URL with an explicit scheme, as opposed to the scp-like ssh shorthand. */
const SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;

/** `[user@]host:path`, git's scp-like shorthand and the default for ssh remotes. */
const SCP_LIKE = /^(?:[^@/]+@)?([^:/]+):(.+)$/;

const TRACEPARENT = /^00-([0-9a-f]{32})-([0-9a-f]{16})-/;

/** An id made entirely of zeroes, which W3C defines as invalid. */
const ALL_ZERO = /^0+$/;

/**
 * Read `{host, owner, name}` out of an origin remote URL. Null when empty,
 * unparseable, or ownerless. Nested paths keep every segment but the last
 * as the owner, so a GitLab subgroup reports `group/subgroup`.
 */
export function parseGitRemoteUrl(url: string): RepositoryIdentity | null {
  const trimmed = url.trim();
  if (trimmed === "") return null;

  if (SCHEME.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      return identityFrom(parsed.hostname, parsed.pathname);
    } catch {
      return null;
    }
  }

  const scp = SCP_LIKE.exec(trimmed);
  if (!scp) return null;
  return identityFrom(scp[1]!, scp[2]!);
}

function identityFrom(host: string, rawPath: string): RepositoryIdentity | null {
  const segments = rawPath.split("/").filter((segment) => segment !== "");
  if (host === "" || segments.length < 2) return null;

  const name = segments[segments.length - 1]!.replace(/\.git$/i, "");
  const owner = segments.slice(0, -1).join("/");
  if (name === "" || owner === "") return null;

  return { host: host.toLowerCase(), owner, name };
}

/**
 * The string the hook compares against what it last sent for this session.
 * Every field that can change mid-session is in it, so a branch switch or a
 * move to another worktree re-posts while a quiet session stays quiet.
 */
export function sessionContextFingerprint(
  { repository, branch, worktree }: SessionContext,
  titles?: {
    title?: string | null;
    name?: string | null;
    parentSessionId?: string | null;
    auxiliary?: boolean;
    placeholderName?: string | null;
  },
): string {
  const repo = repository ? `${repository.host}/${repository.owner}/${repository.name}` : "";
  // The titles are part of the identity on purpose: a renamed session must
  // re-post, or the rename never reaches the platform. The lineage fields come
  // after a NUL as a JSON tuple, only when present, so a plain session keeps
  // the fingerprint it had and no name can collide with them.
  const legacy = `${repo}@${branch ?? ""}#${worktree ?? ""}!${titles?.title ?? ""}~${titles?.name ?? ""}`;
  const lineage = [
    titles?.parentSessionId ?? null,
    titles?.auxiliary === true,
    titles?.placeholderName ?? null,
  ] as const;
  const hasLineage = lineage[0] !== null || lineage[1] || lineage[2] !== null;
  return hasLineage ? `${legacy}\u0000${JSON.stringify(lineage)}` : legacy;
}

/**
 * Parse `OTEL_EXPORTER_OTLP_HEADERS` (comma-separated `key=value` pairs, the
 * first `=` splitting the two) into a header map. A pair with no `=`, or an
 * empty key, is dropped rather than guessed at.
 */
export function parseOtlpHeaders(raw: string | undefined): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const pair of (raw ?? "").split(",")) {
    const trimmed = pair.trim();
    const separator = trimmed.indexOf("=");
    if (separator <= 0) continue;
    const key = trimmed.slice(0, separator).trim();
    if (key === "") continue;
    headers[key] = trimmed.slice(separator + 1).trim();
  }
  return headers;
}

/**
 * The trace and span ids out of a W3C `traceparent`. Only version `00` is
 * accepted (a future version may lay fields out differently). All-zero ids
 * are rejected too: OTel SDKs emit that as "no valid context here".
 */
export function parseTraceparent(raw: string | undefined): TraceContext | null {
  const match = TRACEPARENT.exec(raw?.trim() ?? "");
  if (!match) return null;
  const traceId = match[1]!;
  const spanId = match[2]!;
  if (ALL_ZERO.test(traceId)) return null;
  if (ALL_ZERO.test(spanId)) return null;
  return { traceId, spanId };
}

/**
 * Build the OTLP/HTTP JSON body for one session-context record.
 * Attribute-only by design — no body to parse. Trace/span ids are hex
 * strings, how OTLP JSON spells ids on the wire.
 */
export function buildSessionContextLogPayload({
  sessionId,
  agent,
  context,
  timeUnixNano,
  scopeVersion,
  trace,
  title,
  name,
  parentSessionId,
  auxiliary,
  placeholderName,
  subagentId,
  attributes: customAttributes,
  attributesFromPrompt = false,
}: {
  sessionId: string;
  agent: string;
  context: SessionContext;
  timeUnixNano: string;
  scopeVersion: string;
  trace?: TraceContext | null;
  /** The prompt-derived title, for agents whose telemetry carries none. */
  title?: string | null;
  /** The session's own name, as the harness itself holds it. */
  name?: string | null;
  /** The session that spawned this one, for an agent whose telemetry names no parent. */
  parentSessionId?: string | null;
  /** A session a tool ran for its own job, left out of the Sessions list. */
  auxiliary?: boolean;
  /** Claude's made-up placeholder for an unnamed session, so the platform can drop it. */
  placeholderName?: string | null;
  /**
   * The subagent that declared this context from its own shell, under the
   * key Claude Code stamps on that subagent's calls, so the platform charges
   * those calls here and leaves the main thread's stamp alone.
   */
  subagentId?: string | null;
  /**
   * The custom attributes in effect from this record on, replacing the set
   * before it. `{}` clears; absent leaves the set as it was.
   */
  attributes?: SessionAttributes | null;
  /** The prompt hook's set, for the turn its prompt started. */
  attributesFromPrompt?: boolean;
}): OtlpLogsPayload {
  const attributes: OtlpKeyValue[] = [
    attribute({ key: "event.name", value: SESSION_CONTEXT_EVENT_NAME }),
    attribute({ key: "session.id", value: sessionId }),
    attribute({ key: "coding_agent.name", value: agent }),
  ];
  if (context.repository) {
    attributes.push(
      attribute({ key: "vcs.repository.host", value: context.repository.host }),
      attribute({
        key: "vcs.repository.owner",
        value: context.repository.owner,
      }),
      attribute({ key: "vcs.repository.name", value: context.repository.name }),
    );
  }
  if (context.branch) {
    attributes.push(attribute({ key: "vcs.ref.head.name", value: context.branch }));
  }
  if (context.worktree) {
    attributes.push(attribute({ key: "vcs.worktree.name", value: context.worktree }));
  }
  if (title) {
    attributes.push(attribute({ key: SESSION_TITLE_ATTR, value: title }));
  }
  if (name) {
    attributes.push(attribute({ key: SESSION_NAME_ATTR, value: name }));
  }
  if (parentSessionId) {
    attributes.push(attribute({ key: "parent_session_id", value: parentSessionId }));
  }
  if (auxiliary) {
    attributes.push(attribute({ key: SESSION_AUXILIARY_ATTR, value: "true" }));
  }
  if (placeholderName) {
    attributes.push(attribute({ key: SESSION_PLACEHOLDER_NAME_ATTR, value: placeholderName }));
  }
  if (subagentId) {
    attributes.push(attribute({ key: SUBAGENT_ID_ATTR, value: subagentId }));
  }
  if (customAttributes) {
    attributes.push(
      attribute({
        key: SESSION_ATTRIBUTES_ATTR,
        value: serializeSessionAttributes(customAttributes),
      }),
    );
    if (attributesFromPrompt) {
      attributes.push(attribute({ key: SESSION_ATTRIBUTES_FROM_PROMPT_ATTR, value: "true" }));
    }
  }

  return {
    resourceLogs: [
      {
        resource: {
          attributes: [attribute({ key: "service.name", value: SERVICE_NAME })],
        },
        scopeLogs: [
          {
            scope: { name: SESSION_CONTEXT_SCOPE_NAME, version: scopeVersion },
            logRecords: [
              {
                timeUnixNano,
                severityNumber: SEVERITY_INFO,
                severityText: "INFO",
                eventName: SESSION_CONTEXT_EVENT_NAME,
                attributes,
                ...(trace ? { traceId: trace.traceId, spanId: trace.spanId } : {}),
              },
            ],
          },
        ],
      },
    ],
  };
}

function attribute({ key, value }: { key: string; value: string }): OtlpKeyValue {
  return { key, value: { stringValue: value } };
}

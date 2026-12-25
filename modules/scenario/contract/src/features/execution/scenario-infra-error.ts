/**
 * Classifies scenario-runner failures into handled errors for client rendering.
 * Pure module safe to import from drawer; server classifies and encodes.
 */

export const CODING_ASSISTANT_SURFACES_ONLY_NEEDLE = "serves the coding-assistant surfaces only";

export const ScenarioInfraErrorCode = {
  /** The runner couldn't establish TLS because the certificate isn't trusted. */
  UntrustedCertificate: "scenario_untrusted_certificate",
  /** The runner couldn't reach the platform / target endpoint. */
  PlatformUnreachable: "scenario_platform_unreachable",
  /** The model provider rejected the request (bad key, unknown model, …). */
  ModelProviderError: "scenario_model_provider_error",
  /** The provider answered, but the model wrote no text at all. */
  ModelEmptyResponse: "scenario_model_empty_response",
  /** The project has no model set for one of the roles the run needs. */
  ModelNotConfigured: "scenario_model_not_configured",
  /** Model licensed for coding-assistant only, can't run other simulations. */
  ModelNotAllowedForSurface: "scenario_model_not_allowed_for_surface",
  /** The judge combined a forced function tool with incompatible reasoning. */
  ModelToolReasoningConflict: "scenario_model_tool_reasoning_conflict",
  /** The run exceeded its time budget. */
  ExecutionTimeout: "scenario_execution_timeout",
  /** The runner process itself couldn't boot (a broken build or deployment). */
  RunnerUnavailable: "scenario_runner_unavailable",
  /**
   * The target agent points at a `langwatch agent dev` tunnel whose session
   * seems to have ended. Same code as the app-level handled error
   * (`AgentDevTunnelUnreachableError`) so both surfaces agree on the name.
   */
  AgentDevTunnelUnreachable: "agent_dev_tunnel_unreachable",
  /**
   * Connected agent failures (ADR-128), named with the same codes the relay
   * route answers with so a run and a REST caller read one vocabulary.
   */
  AgentOffline: "agent_offline",
  AgentCallTimeout: "agent_call_timeout",
  AgentCallFailed: "agent_call_failed",
  AgentDisconnected: "agent_disconnected",
  AgentInstanceLost: "agent_instance_lost",
  AgentBusy: "agent_busy",
  /**
   * The agent answered with a session, a result or an envelope above its
   * cap. Any target that keeps a session can fail with it, not only a
   * connected one.
   */
  AgentPayloadTooLarge: "agent_payload_too_large",
  /**
   * The agent's own code raised. NOT an infrastructure failure — it's here
   * because this classifier is the one place a scenario failure becomes
   * customer-readable, and without it a user-code failure gets misbucketed (lw#3439).
   */
  UserCodeError: "scenario_user_code_error",
  /** Anything else that failed at the members level. */
  Infra: "scenario_infra_error",
} as const;

export type ScenarioInfraErrorCode =
  (typeof ScenarioInfraErrorCode)[keyof typeof ScenarioInfraErrorCode];

/**
 * The wire shape stored in a run's `results.error` field. Mirrors the herr
 * envelope (`{ type, message, meta }`) trimmed to what the drawer needs.
 */
export interface ScenarioErrorEnvelope {
  code: ScenarioInfraErrorCode;
  /** Human-readable, safe to show the user. Never a raw stack trace. */
  message: string;
  /** Optional actionable next step. */
  hint?: string;
}

/** Longest message we keep for the generic fallback; raw dumps get trimmed. */
const MAX_GENERIC_MESSAGE_LENGTH = 300;

/** Shown when there is no raw error at all — nothing ever reported a reason. */
const GENERIC_FAILURE_MESSAGE = "The simulation failed before it could run.";

/**
 * Shown when there IS a raw error but none of it can be shown safely. Not
 * GENERIC_FAILURE_MESSAGE: that one asserts the run never started, which is
 * false for a failure suppressed mid-run — a vaguer true sentence beats a precise false one.
 */
const UNREADABLE_FAILURE_MESSAGE =
  "The simulation failed, but it didn't report a reason we can show.";

/** Case-insensitive substring test that tolerates undefined. */
function contains(haystack: string, needle: string): boolean {
  return haystack.toLowerCase().includes(needle.toLowerCase());
}

/**
 * Pull the provider's own error text out of a gateway/provider failure. The Go
 * AI Gateway wraps it as `{"error":{"message":"...","type":"provider_error"}}`,
 * and the `ai` SDK throws bare messages — we prefer the innermost sentence.
 */
function extractProviderMessage(raw: string): string | undefined {
  const jsonMessage = /"message"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(raw)?.[1];
  if (jsonMessage) return jsonMessage.replace(/\\"/g, '"').trim();

  const modelNotFound = /Model not found:\s*[^\n"]+/i.exec(raw)?.[0];
  if (modelNotFound) return modelNotFound.trim();

  if (contains(raw, "API key is invalid")) return "API key is invalid.";
  if (contains(raw, "Incorrect API key")) return "Incorrect API key provided.";

  return undefined;
}

/**
 * Filter internal stack frames and interpreter locations from crash dumps.
 * Fallback uses first line surviving filter to avoid leaking internal paths.
 */
const NOISE_LINE_PATTERNS = [
  /^at\s/,
  /^node:/,
  /^\^+$/,
  /^throw\s/,
  /^Require stack:/i,
  // A `Require stack:` entry is a bare path and nothing else. Without the
  // end anchor this also ate prose bullets like "- /webhooks/agent is down".
  /^-\s*[/\\]\S*$/,
  /^[/\\][^\s]*$/,
  /^Node\.js\s+v?\d/i,
  // Markup: an upstream's HTML error page (a gateway's 502 body, Cloudflare's
  // tunnel page) travels inside adapter errors, and none of it is a sentence
  // a user should read as the failure reason.
  /^<[!/a-zA-Z]/,
] as const;

/** True when a line is pure runtime noise rather than a human explanation. */
function isNoiseLine(line: string): boolean {
  return NOISE_LINE_PATTERNS.some((pattern) => pattern.test(line));
}

/** Blocks output revealing internal paths; final guard against leaking our
 * build, container, or stack frames.
 */
const INTERNALS_PATTERNS = [
  /\bnode:[a-z_]+/,
  // `at Foo (…)` and `at async Foo.bar (…)` — the async form has an extra
  // token, which a fixed `\S+\s+\(` shape missed.
  /\bat\s+(?:async\s+)?\S+\s*\(/,
  /(?:^|[\s'"(])\/app\//,
  /(?:^|[\s'"(/\\])(?:dist|node_modules)[/\\]/,
  /\bscenario-child-process\b/,
  /\.cjs\b/,
] as const;

/** True when a candidate message would expose our internals to the user. */
function exposesInternals(message: string): boolean {
  return INTERNALS_PATTERNS.some((pattern) => pattern.test(message));
}

/** Net bracket depth a line opens (negative when it closes more than it opens). */
function bracketDelta(line: string): number {
  return (line.match(/[{[]/g)?.length ?? 0) - (line.match(/[}\]]/g)?.length ?? 0);
}

/** First human-readable line of crash dump, skipping Node's brace blocks
 * by bracket depth and stray syntax in prose.
 */
function findMeaningfulLine(text: string): string | undefined {
  const lines = text.split("\n").map((line) => line.trim());

  let depth = 0;
  let endedInsideBlock = false;
  for (const line of lines) {
    if (depth > 0) {
      depth = Math.max(0, depth + bracketDelta(line));
      endedInsideBlock = depth > 0;
      continue;
    }
    if (line.startsWith("{")) {
      depth = Math.max(0, bracketDelta(line));
      endedInsideBlock = depth > 0;
      continue;
    }
    if (line.length === 0 || isNoiseLine(line)) continue;
    return line;
  }

  // A block that never closed ate the rest of the dump. That happens for real:
  // the HTTP adapter truncates response bodies mid-string, so unbalanced JSON
  // arrives as a matter of course. Rescan without depth — still skipping lines
  // that open an object, so a balanced block's innards can't surface — rather
  // than lose a genuine sentence sitting under the truncation.
  if (!endedInsideBlock) return undefined;
  return lines.find((line) => line.length > 0 && !line.startsWith("{") && !isNoiseLine(line));
}

/**
 * Where an HTML error document starts inside an otherwise-prose line — the
 * HTTP adapter appends the upstream's body after its own prose, so a gateway's
 * page lands mid-line. Only unambiguous openers match (a bare `<` also appears in prose).
 */
const HTML_DOCUMENT_MARKER = /<!doctype\s+html|<html[\s>]/i;

/**
 * Pull the customer-facing part out of the adapter's user-code failure. The
 * adapter renders `type: <ExceptionClass>` plus an indented traceback whose
 * last line is the exception — prefer that, then the declared type, then what's left.
 */
function extractUserCodeDetail(raw: string): string {
  const lines = raw
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  const exceptionLine = [...lines]
    .reverse()
    .find((line) => /^[A-Za-z_][\w.]*(Error|Exception|Warning)\b/.test(line));

  const declaredType = /^type:\s*(\S+)/m.exec(raw)?.[1];

  const withoutHeadline = lines.filter(
    (line) =>
      !contains(line, "user code raised an error during execution") &&
      !contains(line, "user code error:"),
  );

  // Try exception, then type, then body; fall back to generic when all fail
  // sanitization or contain internals patterns that would leak our infrastructure.
  for (const candidate of [exceptionLine, declaredType, withoutHeadline.join(" ") || raw]) {
    if (!candidate) continue;
    const summary = deriveErrorSummary(candidate);
    if (summary) return summary;
  }
  return UNREADABLE_FAILURE_MESSAGE;
}

/** Collapse raw error blob into single line, strip process wrapper and noise,
 * drop inline HTML, cap length; return undefined when nothing but noise remains.
 */
function deriveErrorSummary(raw: string): string | undefined {
  const withoutWrapper = raw.replace(/^Child process exited with code \d+:\s*/i, "").trim();
  const meaningful = findMeaningfulLine(withoutWrapper);
  if (!meaningful || exposesInternals(meaningful)) return undefined;
  let collapsed = meaningful.replace(/\s+/g, " ").trim();
  const markupStart = collapsed.search(HTML_DOCUMENT_MARKER);
  if (markupStart >= 0) {
    // The prose before the document (status, URL, request id) is all the
    // customer's own data and stays; the page itself never reads as a reason.
    collapsed = collapsed.slice(0, markupStart).trimEnd();
  }
  if (collapsed.length === 0) return undefined;
  if (collapsed.length <= MAX_GENERIC_MESSAGE_LENGTH) return collapsed;
  return `${collapsed.slice(0, MAX_GENERIC_MESSAGE_LENGTH - 1).trimEnd()}…`;
}

/** Markers of a connection that failed outright (refused / DNS / reset / undici fetch). */
const NETWORK_UNREACHABLE_NEEDLES = [
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ECONNRESET",
  "fetch failed",
  "network error",
  // Name resolution, in the two shapes it reaches us: Node prefixes every
  // resolver failure with the syscall, and curl-style clients print prose
  // instead of an errno. Both mean the same thing as ENOTFOUND, which only
  // covers one of the errno values a resolver can return.
  "getaddrinfo",
  "could not resolve hostname",
] as const;

/**
 * What a Cloudflare quick tunnel returns once its local `cloudflared` process
 * has ended: the edge still resolves the hostname but answers HTTP 530 with
 * Cloudflare's "error code: 1033" (tunnel error) body.
 */
const TUNNEL_GONE_NEEDLES = ["HTTP 530", "error code: 1033"] as const;

/**
 * True when the raw text carries BOTH Cloudflare markers. Requiring both is
 * what makes the signal unambiguous: 530 alone can be any origin's own error,
 * and "1033" alone can appear in an ordinary payload.
 */
function isTunnelGoneFailure(text: string): boolean {
  return TUNNEL_GONE_NEEDLES.every((needle) => contains(text, needle));
}

/**
 * True when a raw run failure is transport-level — the connection itself
 * failed, or the tunnel edge reported its origin gone, rather than the target
 * rejecting the request; combined with "target has a devTunnel" to name it.
 */
export function isTransportLevelScenarioFailure(raw: string | undefined): boolean {
  const text = (raw ?? "").trim();
  if (text.length === 0) return false;
  return (
    NETWORK_UNREACHABLE_NEEDLES.some((needle) => contains(text, needle)) ||
    isTunnelGoneFailure(text)
  );
}

interface ClassificationRule {
  /** Any one of these appearing in the raw error selects this rule. */
  needles: string[];
  /**
   * Optional second condition — the rule then needs a needle AND this. Used
   * where the needle words alone don't say whose process actually failed.
   */
  alsoRequires?: (text: string) => boolean;
  /** Build the envelope for a matched raw error. */
  build: (text: string) => ScenarioErrorEnvelope;
}

/** Markers that only an uncaught Node crash prints. */
const NODE_CRASH_MARKERS = ["node:internal/modules", "Require stack:", "at Module._"] as const;

/**
 * The wrapper `scenario.processor.ts` puts on a child that exited non-zero
 * WITHOUT reporting a structured error — exactly when our own runner died
 * before it could say anything; a reported failure never shows this wrapper.
 */
const CHILD_EXIT_WRAPPER = /Child process exited with code \d+/i;

/** Our runner crashed in module loader: requires both crash marker AND the
 * wrapper only our child process gets (not a customer's own module error).
 */
function isOurRunnerCrash(text: string): boolean {
  return (
    CHILD_EXIT_WRAPPER.test(text) && NODE_CRASH_MARKERS.some((marker) => contains(text, marker))
  );
}

/**
 * Classification rules, ordered most-specific-first: a TLS cert failure is more
 * actionable than the generic "fetch failed" it usually rides on, so it wins.
 */
/** `Connected agent call failed (<code>): <message>`, split. */
const CONNECTED_CALL_FAILURE = /Connected agent call failed \(([a-z_0-9]+)\):\s*([^\n]*)/;

/** The connected agent codes a run can fail with, and their copy. */
const CONNECTED_AGENT_ENVELOPES: Record<
  string,
  { code: ScenarioInfraErrorCode; message: string; hint: string }
> = {
  agent_offline: {
    code: ScenarioInfraErrorCode.AgentOffline,
    message: "No process running the connected agent is connected.",
    hint: "Start the process that runs the decorated function, then run again.",
  },
  agent_call_timeout: {
    code: ScenarioInfraErrorCode.AgentCallTimeout,
    message: "The connected agent did not answer a turn before its call budget.",
    hint: "Check the process for slow work, or raise the timeout on the decorated function.",
  },
  agent_call_failed: {
    code: ScenarioInfraErrorCode.AgentCallFailed,
    message: "The connected agent raised an error on a turn.",
    hint: "The process logs carry the stack of the error the function raised.",
  },
  agent_disconnected: {
    code: ScenarioInfraErrorCode.AgentDisconnected,
    message: "The connected agent instance disconnected while it was working on a turn.",
    hint: "Start the process again, then run again. The turn was not sent twice.",
  },
  agent_instance_lost: {
    code: ScenarioInfraErrorCode.AgentInstanceLost,
    message: "The instance this conversation was pinned to is no longer connected.",
    hint: "Start the process again, then run again, or turn off sticky on the decorated function.",
  },
  agent_busy: {
    code: ScenarioInfraErrorCode.AgentBusy,
    message: "Every instance of the connected agent stayed busy for the whole retry budget.",
    hint: "Raise the concurrency on the decorated function, or connect more instances.",
  },
  agent_payload_too_large: {
    code: ScenarioInfraErrorCode.AgentPayloadTooLarge,
    message: "The connected agent answered a turn above the size limit.",
    hint: "Trim the output or the session the function returns, or raise the limit on a self-hosted deployment.",
  },
};

/** The marker every adapter throws a refused session with. */
const SESSION_TOO_LARGE_NEEDLE = "Agent session too large";

/** `... a session of <n> bytes, above the limit of <m> bytes`, split. */
const SESSION_TOO_LARGE_SIZES = /a session of (\d+) bytes, above the limit of (\d+) bytes/;

/**
 * A session above the cap, from any target that keeps one: the base adapter
 * refuses it before the run reads the reply, so the agent's own words never
 * enter the message and the sizes are the only detail to carry.
 */
function sessionTooLargeRule(): ClassificationRule {
  return {
    needles: [SESSION_TOO_LARGE_NEEDLE],
    build: (text) => {
      const sizes = SESSION_TOO_LARGE_SIZES.exec(text);
      const detail = sizes ? ` It is ${sizes[1]} bytes; the limit is ${sizes[2]} bytes.` : "";
      return {
        code: ScenarioInfraErrorCode.AgentPayloadTooLarge,
        message: `The agent returned a session value above the size limit.${detail}`,
        hint: "Return a small value as the session, such as a conversation id or a token, not the conversation itself.",
      };
    },
  };
}

function connectedAgentRules(): ClassificationRule[] {
  return Object.entries(CONNECTED_AGENT_ENVELOPES).map(([code, envelope]) => ({
    needles: [`Connected agent call failed (${code})`],
    build: (text) => {
      const remote = CONNECTED_CALL_FAILURE.exec(text)?.[2]?.trim();
      // The function's own error is the whole point of agent_call_failed;
      // for the other codes the relay's sentence and ours say the same thing.
      const message =
        code === "agent_call_failed" && remote
          ? `The connected agent raised: ${remote.slice(0, MAX_GENERIC_MESSAGE_LENGTH)}`
          : envelope.message;
      return { code: envelope.code, message, hint: envelope.hint };
    },
  }));
}

/**
 * The marker the scenario runner throws when a model answers with no text at
 * all — the provider accepted and answered, the answer just carried no words,
 * e.g. a reasoning model spending its whole budget on reasoning.
 */
const EMPTY_MODEL_RESPONSE_NEEDLE = "No response content from LLM";

/**
 * Which model went quiet, read from the `[AgentName]` prefix the scenario
 * runner wraps every agent failure in — naming it matters because the
 * simulated user/judge models are changed in a different place than the agent's own.
 */
const EMPTY_MODEL_RESPONSE_SUBJECTS: Record<string, string> = {
  UserSimulatorAgent: "The model that plays the simulated user",
  JudgeAgent: "The judge model",
};

/** The `[AgentName]` prefix of a wrapped agent failure. */
const AGENT_NAME_PREFIX = /\[([A-Za-z0-9_]+)\]/;

function emptyModelResponseRule(): ClassificationRule {
  return {
    needles: [EMPTY_MODEL_RESPONSE_NEEDLE],
    build: (text) => {
      const agentName = AGENT_NAME_PREFIX.exec(text)?.[1] ?? "";
      const subject = EMPTY_MODEL_RESPONSE_SUBJECTS[agentName] ?? "The model";
      // The simulated user is asked again twice before the runner gives up;
      // the judge is not, since an empty judge answer is a normal answer.
      const retried =
        agentName === "UserSimulatorAgent"
          ? "The simulation asked it again twice before giving up. "
          : "";
      return {
        code: ScenarioInfraErrorCode.ModelEmptyResponse,
        message: `${subject} answered with no text, so the simulation could not go on. The provider accepted the request and answered; the answer held no words.`,
        hint: `${retried}A reasoning model can spend its whole answer on reasoning and write nothing. Select a different model in Settings > Model Providers, or give the scenario a clear end condition so the model always has something to say.`,
      };
    },
  };
}

/**
 * What the `ai` SDK puts in front of every request that never got an answer
 * from the model endpoint. A refused certificate or rejected key arrives
 * under this same wrapper too, so it classifies only what no other rule names.
 */
const MODEL_ENDPOINT_UNREACHABLE_NEEDLE = "Cannot connect to API";

function modelEndpointUnreachableRule(): ClassificationRule {
  return {
    needles: [MODEL_ENDPOINT_UNREACHABLE_NEEDLE],
    build: () => ({
      code: ScenarioInfraErrorCode.PlatformUnreachable,
      message: "The simulation could not reach the model endpoint, so no model answered.",
      hint: "Check that the model provider is up and reachable from LangWatch, then run again.",
    }),
  };
}

/**
 * `ModelNotConfiguredError`'s own message, which is the whole of a refused run's error.
 * Anchored, so an agent that quotes the same words mid-reply is not read as this project's.
 */
const MODEL_NOT_CONFIGURED = /^No model configured for "(scenarios\.[a-z_]+)"/;

/** Whose model is missing, and the Default models columns that can supply it. */
const MODEL_NOT_CONFIGURED_COPY: Record<string, { subject: string; column: string }> = {
  "scenarios.user_simulator": { subject: "the simulated user", column: "Default" },
  "scenarios.judge": { subject: "the judge", column: "Judge or Default" },
  "scenarios.agent_under_test": { subject: "the prompt being tested", column: "Default" },
};

function modelNotConfiguredRule(): ClassificationRule {
  return {
    needles: ["No model configured for"],
    alsoRequires: (text) => MODEL_NOT_CONFIGURED.test(text),
    build: (text) => {
      const featureKey = MODEL_NOT_CONFIGURED.exec(text)?.[1] ?? "";
      const { subject, column } = MODEL_NOT_CONFIGURED_COPY[featureKey] ?? {
        subject: "this simulation",
        column: "Default",
      };
      return {
        code: ScenarioInfraErrorCode.ModelNotConfigured,
        message: `No model is set for ${subject}, so the simulation could not start.`,
        hint: `Go to Settings > Model providers, set a ${column} model under Default models, then run again.`,
      };
    },
  };
}

const CLASSIFICATION_RULES: ClassificationRule[] = [
  // Connected agent failures with code in brackets; must precede user-code
  // rule so agent function errors don't read as infrastructure failures.
  ...connectedAgentRules(),
  {
    // Must precede all needle rules: customer tracebacks contain "timed out",
    // "ECONNREFUSED" etc., so user-code failures would false-match as infra
    // failures (lw#3439). Uses fixed adapter headline, not user content.
    needles: ["user code raised an error during execution"],
    build: (text) => ({
      code: ScenarioInfraErrorCode.UserCodeError,
      message: `The agent's code raised an error: ${extractUserCodeDetail(text)}`,
      hint: "This is an error in the agent's own code, not in LangWatch. Open the run's trace for the full traceback.",
    }),
  },
  // A model that answered with nothing. Ahead of the provider rule: the two
  // read alike in the raw text, and only this one is true of a request the
  // provider accepted.
  emptyModelResponseRule(),
  // A session the adapter itself refused. The connected relay writes its own
  // `agent_payload_too_large` envelope, so this rule only ever sees the text
  // an adapter wrote, never a connected agent's own words.
  sessionTooLargeRule(),
  {
    // Untrusted TLS certificate — the local-dev self-signed-cert case.
    needles: [
      "self-signed certificate",
      "self signed certificate",
      "SELF_SIGNED_CERT_IN_CHAIN",
      "DEPTH_ZERO_SELF_SIGNED_CERT",
      "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
      "unable to get local issuer certificate",
    ],
    build: () => ({
      code: ScenarioInfraErrorCode.UntrustedCertificate,
      message:
        "Couldn't establish a secure connection while running the simulation — the certificate presented by the server isn't trusted.",
      hint: "This is common in local development with self-signed certificates. Trust your local certificate authority (run `haven up`, which installs and trusts it), or point NODE_EXTRA_CA_CERTS at your CA bundle so the simulation runner trusts it.",
    }),
  },
  {
    // OpenAI Chat Completions rejects the exact combination Scenario's judge
    // uses when a model enables reasoning by default. Keep this before the
    // generic provider rule so the user gets an actionable, prose-free
    // handled error even if an unrecognised model reaches the provider.
    needles: ["Function tools with reasoning_effort are not supported"],
    build: () => ({
      code: ScenarioInfraErrorCode.ModelToolReasoningConflict,
      message:
        "The selected judge model cannot use its current reasoning mode with the judge's function tool.",
      hint: "Choose a different judge model. If you manage this model request directly, use the Responses API or disable reasoning for Chat Completions.",
    }),
  },
  modelNotConfiguredRule(),
  {
    // A terms-restricted model (codex) ran outside the coding-assistant
    // surfaces its plan licenses for — the resolver only lets a saved value
    // reach execution when it predates the restriction. Kept ahead of the
    // generic model-provider rule below since this is more specific and actionable.
    needles: [CODING_ASSISTANT_SURFACES_ONLY_NEEDLE],
    build: () => ({
      code: ScenarioInfraErrorCode.ModelNotAllowedForSurface,
      message:
        "The configured model is only licensed for coding-assistant features and can't run this simulation.",
      hint: "Choose a different default model in Settings > Model Providers.",
    }),
  },
  {
    // Model-provider rejection (bad key, unknown model, provider error).
    needles: [
      "provider_error",
      "API key is invalid",
      "Incorrect API key",
      "invalid_api_key",
      "Model not found",
    ],
    build: (text) => {
      const providerMessage = extractProviderMessage(text);
      return {
        code: ScenarioInfraErrorCode.ModelProviderError,
        message: providerMessage
          ? `The model provider rejected the request: ${providerMessage}`
          : "The model provider rejected the request while running the simulation.",
        hint: "Check the model name and that the provider's API key is valid in your model provider settings.",
      };
    },
  },
  {
    // The runner process died before it could run anything — a module missing
    // from the production bundle, a native addon that won't load, an ESM/CJS
    // mismatch. Always our deployment, never the customer's scenario. The build
    // gate in scripts/build-server.mjs stops the common cause; this rule is the
    // user-facing half for anything that still gets through.
    needles: [
      "MODULE_NOT_FOUND",
      "ERR_MODULE_NOT_FOUND",
      "Cannot find module",
      "Cannot find package",
      "ERR_REQUIRE_ESM",
      "ERR_DLOPEN_FAILED",
    ],
    alsoRequires: isOurRunnerCrash,
    build: () => ({
      code: ScenarioInfraErrorCode.RunnerUnavailable,
      message: "The simulation runner couldn't start, so the scenario never ran.",
      hint: "This is a fault on our side, not a problem with your scenario. Retry the run, and contact support if it keeps happening.",
    }),
  },
  {
    // "did not respond within" is the serialized adapters' own timeout
    // wording; without it an adapter timeout fell through to the generic
    // bucket and lost its actionable hint (lw#3439).
    needles: ["timed out", "ETIMEDOUT", "did not respond within"],
    build: () => ({
      code: ScenarioInfraErrorCode.ExecutionTimeout,
      message: "The simulation timed out before it finished.",
      hint: "The agent or model may be taking too long to respond. Try again, or simplify the scenario.",
    }),
  },
  {
    // A Cloudflare quick tunnel whose local `cloudflared` process ended: the
    // edge answers HTTP 530 with the "error code: 1033" body. Named here,
    // without any devTunnel config lookup, so failures the scenario SDK
    // records itself (which never pass through the failure handler) still
    // read as a dead tunnel instead of a generic error carrying raw HTML.
    needles: ["HTTP 530"],
    alsoRequires: isTunnelGoneFailure,
    build: () => ({
      code: ScenarioInfraErrorCode.AgentDevTunnelUnreachable,
      message:
        "The agent points at a local development tunnel that is no longer " +
        "responding. The `langwatch agent dev` session that created it has " +
        "probably ended.",
      hint: "Run `langwatch agent dev` again on the machine that started the tunnel, or restore the agent's URL in its settings.",
    }),
  },
  // A request that never reached the model endpoint, with no cause of its
  // own. Last of the named rules: the `ai` SDK puts this same wrapper around
  // a refused certificate and a rejected key, so anything that names a cause
  // must be read before it.
  modelEndpointUnreachableRule(),
  {
    // Network unreachable (connection refused / DNS / reset / undici fetch).
    needles: [...NETWORK_UNREACHABLE_NEEDLES],
    build: (text) => {
      const host = extractTargetHost(text);
      return {
        code: ScenarioInfraErrorCode.PlatformUnreachable,
        message: host
          ? `Couldn't reach the agent target ${host} while running the simulation.`
          : "Couldn't reach the endpoint while running the simulation.",
        hint: "Check that the target service is running and reachable from LangWatch.",
      };
    },
  },
];

/**
 * The target host named by an HTTP agent transport error, when the raw text
 * is one. Carried through to the customer-facing copy since knowing which
 * target failed is most of what makes the message actionable.
 */
function extractTargetHost(text: string): string | undefined {
  return /HTTP agent target (\S+) could not be reached/.exec(text)?.[1];
}

/**
 * The class name of the adapter, which the scenario runner writes in front of
 * every failure (`[SerializedConnectedAgentAdapter] ...`) — an implementation
 * detail that pushes the sentence that matters off the first line.
 */
const RUNNER_ADAPTER_PREFIX = /^\[\w*Adapter\]\s*/;

/** The same text with the runner's adapter name taken off the front. */
function withoutAdapterName(text: string): string {
  return text.replace(RUNNER_ADAPTER_PREFIX, "");
}

/**
 * Classify a raw scenario-runner error string into a handled error envelope.
 * Falls back to a trimmed generic message so we never lose information, but
 * never surface a raw dump.
 */
export function classifyScenarioInfraError(raw: string | undefined): ScenarioErrorEnvelope {
  const text = withoutAdapterName((raw ?? "").trim());

  if (text.length === 0) {
    return {
      code: ScenarioInfraErrorCode.Infra,
      message: GENERIC_FAILURE_MESSAGE,
    };
  }

  for (const rule of CLASSIFICATION_RULES) {
    const hasMatchingNeedle = rule.needles.some((needle) => contains(text, needle));
    if (hasMatchingNeedle && (rule.alsoRequires?.(text) ?? true)) {
      return rule.build(text);
    }
  }

  return {
    code: ScenarioInfraErrorCode.Infra,
    message: deriveErrorSummary(text) ?? UNREADABLE_FAILURE_MESSAGE,
  };
}

/** Encode an envelope for storage in the run's `results.error` string field. */
export function encodeScenarioError(envelope: ScenarioErrorEnvelope): string {
  return JSON.stringify(envelope);
}

/**
 * Decode a run's `results.error` string back into an envelope. Returns null for
 * legacy plain-string errors (or anything that isn't one of our envelopes) so
 * callers can fall back to rendering the raw string.
 */
export function decodeScenarioError(raw: string | undefined | null): ScenarioErrorEnvelope | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const candidate = parsed as Record<string, unknown>;
  if (typeof candidate.code !== "string" || typeof candidate.message !== "string") {
    return null;
  }
  const knownCode = (Object.values(ScenarioInfraErrorCode) as string[]).includes(candidate.code);
  if (!knownCode) return null;
  return {
    code: candidate.code as ScenarioInfraErrorCode,
    message: candidate.message,
    ...(typeof candidate.hint === "string" ? { hint: candidate.hint } : {}),
  };
}

/** Extract human text from run's error string: prefers `message` from JSON,
 * falls back to `stack` then raw string (not bare `{name,message,stack}`).
 */
export function extractScenarioErrorText(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    try {
      const parsed = JSON.parse(trimmed) as {
        message?: unknown;
        stack?: unknown;
      };
      if (typeof parsed.message === "string" && parsed.message.length > 0) {
        return withoutAdapterName(parsed.message);
      }
      if (typeof parsed.stack === "string" && parsed.stack.length > 0) {
        return withoutAdapterName(parsed.stack);
      }
    } catch {
      return withoutAdapterName(raw);
    }
  }
  return withoutAdapterName(raw);
}

/**
 * Resolve any raw run-error string into a handled-error envelope for display.
 * Prefers an already-encoded envelope, otherwise classifies the extracted
 * text — the single entry point the run drawer uses for every error shape.
 */
export function resolveScenarioError(raw: string): ScenarioErrorEnvelope {
  return decodeScenarioError(raw) ?? classifyScenarioInfraError(extractScenarioErrorText(raw));
}

/**
 * The raw text behind a failure, for a reader who opens the details. The
 * customer-facing message says what happened; this says where — the SDK's
 * `{ name, message, stack }` payload's stack, or undefined for our own envelopes.
 */
export function extractScenarioErrorDetail(raw: string | null | undefined): string | undefined {
  const trimmed = (raw ?? "").trim();
  if (trimmed.length === 0) return undefined;
  if (decodeScenarioError(trimmed)) return undefined;
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    return extractErrorPayloadDetail(trimmed) ?? trimmed;
  }
  return trimmed;
}

/**
 * The detail inside the scenario SDK's `{ name, message, stack }` payload:
 * the stack, or the message when the runner recorded none. An object of any
 * other shape is still shown, formatted rather than as one long line.
 */
function extractErrorPayloadDetail(trimmed: string): string | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== "object") return undefined;
  const payload = parsed as { stack?: unknown; message?: unknown };
  const stack = typeof payload.stack === "string" ? payload.stack.trim() : "";
  if (stack.length > 0) return stack;
  const message = typeof payload.message === "string" ? payload.message.trim() : "";
  if (message.length > 0) return message;
  return JSON.stringify(parsed, null, 2);
}

/** Short human title for an envelope code, for the drawer's error heading. */
export function scenarioErrorTitle(code: ScenarioInfraErrorCode): string {
  switch (code) {
    case ScenarioInfraErrorCode.UntrustedCertificate:
      return "Secure connection failed";
    case ScenarioInfraErrorCode.PlatformUnreachable:
      return "Couldn't reach the endpoint";
    case ScenarioInfraErrorCode.ModelProviderError:
      return "Model provider error";
    case ScenarioInfraErrorCode.ModelEmptyResponse:
      return "Model answered with no text";
    case ScenarioInfraErrorCode.ModelNotConfigured:
      return "Choose a model first";
    case ScenarioInfraErrorCode.ModelNotAllowedForSurface:
      return "Model not allowed for this simulation";
    case ScenarioInfraErrorCode.ModelToolReasoningConflict:
      return "Judge model configuration conflict";
    case ScenarioInfraErrorCode.ExecutionTimeout:
      return "Simulation timed out";
    case ScenarioInfraErrorCode.RunnerUnavailable:
      return "Simulation runner unavailable";
    case ScenarioInfraErrorCode.AgentDevTunnelUnreachable:
      return "Local tunnel not responding";
    case ScenarioInfraErrorCode.AgentOffline:
      return "Connected agent not running";
    case ScenarioInfraErrorCode.AgentCallTimeout:
      return "Connected agent did not answer in time";
    case ScenarioInfraErrorCode.AgentCallFailed:
      return "Connected agent raised an error";
    case ScenarioInfraErrorCode.AgentDisconnected:
      return "Connected agent disconnected";
    case ScenarioInfraErrorCode.AgentInstanceLost:
      return "Pinned instance is gone";
    case ScenarioInfraErrorCode.AgentBusy:
      return "Connected agent busy";
    case ScenarioInfraErrorCode.AgentPayloadTooLarge:
      return "Agent answer too large";
    case ScenarioInfraErrorCode.UserCodeError:
      return "The agent's code failed";
    case ScenarioInfraErrorCode.Infra:
      return "Simulation failed";
    default: {
      const _exhaustive: never = code;
      return _exhaustive;
    }
  }
}

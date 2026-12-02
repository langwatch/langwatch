import type { StreamRestorer } from "./restore";
/**
 * Redact-and-restore around an OpenAI client's chat completions (`create`
 * and `parse`, streams included). Outgoing messages are redacted, so the
 * model only sees placeholders. In the answer, tool call arguments, parsed
 * output and content are restored, so the app's tools run with real values.
 * Tool results sent back on the next turn are redacted again with the same
 * numbering, since the session carries the mapping. The wrapper denies by
 * default: every other method or resource, the raw `post()`/`request()`
 * included, throws `PiiUncoveredEndpointError`; only `models` and plain
 * values such as `apiKey` or `baseURL` are passed through.
 */
import { jsonTextSlots, PiiSession, type PiiSessionOptions, type TextSlot } from "./session";

type AnyRecord = Record<string, any>;

export const openAIMessageSlots = (messages: AnyRecord[]): TextSlot[] => {
  const slots: TextSlot[] = [];
  for (const message of messages) {
    if (typeof message.content === "string" && message.content) {
      slots.push({ text: message.content, set: (value) => (message.content = value) });
    } else if (Array.isArray(message.content)) {
      for (const part of message.content as AnyRecord[]) {
        if (part?.type === "text" && typeof part.text === "string" && part.text) {
          slots.push({ text: part.text, set: (value) => (part.text = value) });
        }
      }
    }
    for (const toolCall of (message.tool_calls ?? []) as AnyRecord[]) {
      const fn = toolCall?.function as AnyRecord | undefined;
      if (fn && typeof fn.arguments === "string") {
        slots.push(...jsonTextSlots(fn.arguments, (value) => (fn.arguments = value)));
      }
    }
  }
  return slots;
};

/** An endpoint the wrapper does not redact was called on a wrapped client. */
export class PiiUncoveredEndpointError extends Error {
  readonly code = "pii_uncovered_endpoint";
  constructor(readonly endpoint: string) {
    super(
      `${endpoint} is not covered by PII redaction, so it was not sent. Use chat.completions.create or chat.completions.parse, or call it on the unwrapped client for input without personal data.`,
    );
  }
}

/** Client namespaces that are passed through: they send no conversation text. */
const ALLOWED_NAMESPACES = new Set(["models"]);

/**
 * A value read from the client that cannot send a request: a primitive (the
 * API key, base URL, timeout) or a plain options object. Resources, methods
 * and class instances can send one, so they are refused.
 */
const isPlainData = (value: unknown): boolean => {
  if (value === null || (typeof value !== "object" && typeof value !== "function")) return true;
  if (typeof value === "function") return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

/** A stand-in whose every call throws `PiiUncoveredEndpointError`. */
const refuse = (path: string): any =>
  new Proxy(function uncovered() {
    // Only a call target: the proxy traps every use.
  }, {
    get: (_target, property) =>
      typeof property === "symbol" || property === "then"
        ? undefined
        : refuse(`${path}.${property}`),
    apply: () => {
      throw new PiiUncoveredEndpointError(path);
    },
    construct: () => {
      throw new PiiUncoveredEndpointError(path);
    },
  });

const restoreMessage = (
  message: AnyRecord,
  session: PiiSession,
  mappingId: string | undefined,
): void => {
  if (typeof message.content === "string") {
    const raw = message.content;
    message.content = session.restore(raw, { mappingId });
    session.remember(message.content, raw);
  }
  if (message.parsed != null) message.parsed = session.restore(message.parsed, { mappingId });
  for (const toolCall of (message.tool_calls ?? []) as AnyRecord[]) {
    const fn = toolCall.function as AnyRecord | undefined;
    if (typeof fn?.arguments === "string") {
      const raw = fn.arguments;
      fn.arguments = session.restore(raw, { mappingId });
      session.remember(fn.arguments, raw);
    }
    if (fn?.parsed_arguments != null) {
      fn.parsed_arguments = session.restore(fn.parsed_arguments, { mappingId });
    }
  }
};

async function* restoreChunks(
  stream: AsyncIterable<AnyRecord>,
  session: PiiSession,
  mappingId: string | undefined,
): AsyncGenerator<AnyRecord> {
  const content = new Map<number, StreamRestorer>();
  const args = new Map<string, StreamRestorer>();
  const restorerFor = <K>(store: Map<K, StreamRestorer>, key: K, json: boolean) => {
    let restorer = store.get(key);
    if (!restorer) {
      restorer = session.streamRestorer({ json, mappingId });
      store.set(key, restorer);
    }
    return restorer;
  };

  for await (const chunk of stream) {
    for (const choice of (chunk?.choices ?? []) as AnyRecord[]) {
      const index = (choice.index as number | undefined) ?? 0;
      const delta = choice.delta as AnyRecord | undefined;
      if (!delta) continue;
      const finished = choice.finish_reason != null;
      if (typeof delta.content === "string" || finished) {
        const restorer = restorerFor(content, index, false);
        let text = restorer.push(typeof delta.content === "string" ? delta.content : "");
        if (finished) text += restorer.flush();
        if (typeof delta.content === "string" || text) delta.content = text;
      }
      for (const toolCall of (delta.tool_calls ?? []) as AnyRecord[]) {
        if (typeof toolCall.function?.arguments === "string") {
          const key = `${index}:${(toolCall.index as number | undefined) ?? 0}`;
          toolCall.function.arguments = restorerFor(args, key, true).push(
            toolCall.function.arguments,
          );
        }
      }
    }
    yield chunk;
  }
}

/**
 * The same kind of stream the SDK returned (`Stream`, with its `controller`,
 * `tee()` and `toReadableStream()`), reading restored chunks. A plain async
 * iterable from another client comes back as an async generator.
 */
const restoreStream = (
  stream: AnyRecord,
  session: PiiSession,
  mappingId: string | undefined,
): AsyncIterable<AnyRecord> => {
  const StreamClass = stream?.constructor as
    | (new (iterator: () => AsyncIterator<AnyRecord>, controller: AbortController, client?: unknown) => AsyncIterable<AnyRecord>)
    | undefined;
  if (typeof StreamClass === "function" && stream.controller instanceof AbortController) {
    return new StreamClass(
      () => restoreChunks(stream as AsyncIterable<AnyRecord>, session, mappingId),
      stream.controller,
      stream._client,
    );
  }
  return restoreChunks(stream as AsyncIterable<AnyRecord>, session, mappingId);
};

export interface PiiOpenAIOptions extends PiiSessionOptions {
  /** Share one session between clients, or keep it across requests. */
  session?: PiiSession;
}

/**
 * Wrap an `OpenAI` client so the model never sees PII. Use one wrapped
 * client (or one `session`) per conversation to keep the numbering stable.
 * The session is on `client.piiSession`. `create` and `parse` keep the
 * SDK's `APIPromise` helpers (`withResponse()`, `asResponse()`), and a
 * stream keeps the SDK's `Stream` helpers.
 */
export const wrapOpenAI = <T extends object>(
  client: T,
  options: PiiOpenAIOptions = {},
): T & { piiSession: PiiSession } => {
  const session = options.session ?? new PiiSession(options);
  const source = client as AnyRecord;
  const completions = source.chat.completions as AnyRecord;
  // The SDK hands the same parsed answer to `then` and `withResponse`, so
  // each answer is restored once.
  const restored = new WeakMap<object, unknown>();

  const restoreAnswer = (data: unknown, stream: boolean, mappingId: string | undefined) => {
    if (!data || typeof data !== "object") return data;
    if (!restored.has(data)) {
      if (stream) {
        restored.set(data, restoreStream(data as AnyRecord, session, mappingId));
      } else {
        for (const choice of ((data as AnyRecord).choices ?? []) as AnyRecord[]) {
          if (choice.message) restoreMessage(choice.message as AnyRecord, session, mappingId);
        }
        restored.set(data, data);
      }
    }
    return restored.get(data);
  };

  const covered = (method: "create" | "parse") => (body: AnyRecord, requestOptions?: unknown) => {
    const sent = (async () => {
      const messages = structuredClone(body.messages ?? []) as AnyRecord[];
      await session.redactSlots(openAIMessageSlots(messages));
      const mappingId = session.mappingId;
      // Kept inside an object so the SDK's APIPromise is not awaited here.
      const call = completions[method].call(completions, { ...body, messages }, requestOptions);
      return { call: call as AnyRecord, mappingId };
    })();
    const stream = method === "create" && Boolean(body.stream);
    const answer = sent.then(async ({ call, mappingId }) =>
      restoreAnswer(await (call as PromiseLike<unknown>), stream, mappingId),
    );
    // A caller using only `withResponse()` handles its own rejection.
    answer.catch(() => undefined);
    return Object.assign(answer, {
      withResponse: () =>
        sent.then(async ({ call, mappingId }) => {
          const response = (await call.withResponse()) as AnyRecord;
          return { ...response, data: restoreAnswer(response.data, stream, mappingId) };
        }),
      asResponse: () => sent.then(({ call }) => call.asResponse() as Promise<Response>),
    });
  };
  const create = covered("create");
  const parse = covered("parse");

  const wrappedCompletions = new Proxy(completions, {
    get: (target, property, receiver) => {
      if (property === "create") return create;
      if (property === "parse") return parse;
      const value: unknown = Reflect.get(target, property, receiver);
      if (typeof property === "symbol" || isPlainData(value)) return value;
      return refuse(`chat.completions.${property}`);
    },
  });
  const wrappedChat = new Proxy(source.chat as AnyRecord, {
    get: (target, property, receiver) => {
      if (property === "completions") return wrappedCompletions;
      const value: unknown = Reflect.get(target, property, receiver);
      if (typeof property === "symbol" || isPlainData(value)) return value;
      return refuse(`chat.${property}`);
    },
  });
  return new Proxy(source, {
    get: (target, property, receiver) => {
      if (property === "chat") return wrappedChat;
      if (property === "piiSession") return session;
      if (property === "withOptions" && typeof target.withOptions === "function") {
        return (...args: unknown[]) => wrapOpenAI(target.withOptions(...args), { session });
      }
      const value: unknown = Reflect.get(target, property, receiver);
      if (typeof property === "symbol" || isPlainData(value)) return value;
      if (ALLOWED_NAMESPACES.has(property)) return value;
      return refuse(property);
    },
  }) as T & { piiSession: PiiSession };
};

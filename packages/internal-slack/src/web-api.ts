const SLACK_API_BASE = "https://slack.com/api";
/** Long enough for a slow Slack, short enough that a blackholed one does not hold a caller. */
const REQUEST_TIMEOUT_MS = 10_000;
/** Safety bound only: reaching it with a cursor left throws, it never reads as "not found". */
const MAX_HISTORY_PAGES = 50;

/** The request seam, injected so a suite never opens a socket. */
export type SlackWebApiFetch = (
  url: string,
  init: RequestInit & { signal: AbortSignal },
) => Promise<Response>;

export type SlackMessagePayload = Readonly<{
  text?: string;
  blocks?: unknown[];
  attachments?: unknown[];
  thread_ts?: string;
  unfurl_links?: false;
  unfurl_media?: false;
  metadata?: { event_type: string; event_payload: Record<string, string> };
}>;

type SlackBody = {
  ok?: boolean;
  error?: string;
  channel?: string;
  ts?: string;
  messages?: {
    ts?: string;
    metadata?: { event_type?: string; event_payload?: Record<string, unknown> };
  }[];
  response_metadata?: { next_cursor?: string };
};

function matching({
  messages,
  eventType,
  key,
}: {
  messages: NonNullable<SlackBody["messages"]>;
  eventType: string;
  key: string;
}): { ts: string }[] {
  return messages.flatMap(({ ts, metadata }) =>
    ts && metadata?.event_type === eventType && metadata.event_payload?.key === key ? [{ ts }] : [],
  );
}

/** A base URL without its trailing slashes; a loop, as a `/\/+$/` regex backtracks on many. */
const withoutTrailingSlashes = (base: string): string => {
  let end = base.length;
  while (end > 0 && base[end - 1] === "/") end--;
  return base.slice(0, end);
};

/** Slack answered `ok: false`; `code` is Slack's own error, such as `message_not_found`. */
export class SlackRejectedError extends Error {
  constructor(
    label: string,
    readonly code: string,
  ) {
    super(`${label}: Slack rejected the message: ${code}`);
    this.name = "SlackRejectedError";
  }
}

/**
 * LangWatch's own Slack Web API client, one bot token. Slack answers 200 on a
 * logical failure, so the outcome is read from the body's `ok` flag. A redirect
 * is refused: a 3xx would carry the bearer token somewhere else.
 */
export class SlackWebApiClient {
  private constructor(
    private readonly token: string,
    private readonly apiBase: string,
    private readonly send: SlackWebApiFetch,
  ) {}

  static create({
    token,
    apiBase,
    fetch: send,
  }: {
    token: string;
    apiBase?: string;
    fetch?: SlackWebApiFetch;
  }): SlackWebApiClient {
    return new SlackWebApiClient(
      token,
      withoutTrailingSlashes(apiBase ?? SLACK_API_BASE),
      send ?? ((url, init) => fetch(url, init)),
    );
  }

  async postMessage({
    channel,
    payload,
    label,
  }: {
    channel: string;
    payload: SlackMessagePayload;
    label: string;
  }): Promise<{ channel: string; ts: string }> {
    const body = await this.call({
      method: "chat.postMessage",
      json: { channel, ...payload },
      label,
    });
    return { channel: body.channel ?? channel, ts: body.ts ?? "" };
  }

  async updateMessage({
    channel,
    ts,
    payload,
    label,
  }: {
    channel: string;
    ts: string;
    payload: SlackMessagePayload;
    label: string;
  }): Promise<void> {
    await this.call({ method: "chat.update", json: { channel, ts, ...payload }, label });
  }

  /** Deletes a message this bot posted; one already gone (`message_not_found`) is fine. */
  async deleteMessage({
    channel,
    ts,
    label,
  }: {
    channel: string;
    ts: string;
    label: string;
  }): Promise<void> {
    try {
      await this.call({ method: "chat.delete", json: { channel, ts }, label });
    } catch (error) {
      if (error instanceof SlackRejectedError && error.code === "message_not_found") return;
      throw error;
    }
  }

  /**
   * Messages in a channel (or one thread) since `oldest` (epoch seconds) with
   * this metadata event type and payload key, from the first page that has
   * any. Reaching the page cap with none throws, as it would read as absence.
   */
  async findMessagesByMetadata({
    channel,
    eventType,
    key,
    oldest,
    latest,
    threadTs,
    label,
  }: {
    channel: string;
    eventType: string;
    key: string;
    oldest: number;
    /** Epoch seconds; none reads up to now. */
    latest?: number;
    threadTs?: string;
    label: string;
  }): Promise<{ ts: string }[]> {
    let cursor: string | undefined;
    for (let page = 0; page < MAX_HISTORY_PAGES; page++) {
      const query: Record<string, string> = {
        channel,
        oldest: String(oldest),
        ...(latest === undefined ? {} : { latest: String(latest) }),
        include_all_metadata: "true",
        ...(threadTs ? { ts: threadTs } : {}),
        ...(cursor ? { cursor } : {}),
      };
      const body = await this.call({
        method: threadTs ? "conversations.replies" : "conversations.history",
        query,
        label,
      });
      const found = matching({ messages: body.messages ?? [], eventType, key });
      cursor = body.response_metadata?.next_cursor || undefined;
      if (found.length > 0 || !cursor) return found;
    }
    throw new Error(`${label}: search cut off after ${MAX_HISTORY_PAGES} pages; retry`);
  }

  private async call({
    method,
    json,
    query,
    label,
  }: {
    method: string;
    json?: Record<string, unknown>;
    query?: Record<string, string>;
    label: string;
  }): Promise<SlackBody> {
    const url = `${this.apiBase}/${method}${query ? `?${new URLSearchParams(query).toString()}` : ""}`;
    const response = await this.send(url, {
      method: query ? "GET" : "POST",
      headers: {
        Authorization: `Bearer ${this.token}`,
        ...(query ? {} : { "Content-Type": "application/json; charset=utf-8" }),
      },
      ...(query ? {} : { body: JSON.stringify(json) }),
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (!response.ok) throw new Error(`${label}: HTTP ${response.status}`);

    const body = (await response.json().catch(() => null)) as SlackBody | null;
    if (body === null) throw new Error(`${label}: unparseable response`);
    if (!body.ok) throw new SlackRejectedError(label, body.error ?? "unknown_error");
    return body;
  }
}

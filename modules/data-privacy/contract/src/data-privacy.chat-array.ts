function isChatMessage(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** How one form of a conversation (JSON text, OTLP list) reads and edits a message. */
export type ChatMessageForm<M> = Readonly<{
  /** Every role the message states; a sender may repeat the entry. */
  rolesOf: (message: M) => readonly unknown[];
  hasToolCalls: (message: M) => boolean;
  withoutToolCalls: (message: M) => M;
}>;

/** The one drop rule over a conversation's messages, whichever form carries them. */
export function stripChatMessages<M>({
  messages,
  roles,
  stripToolCalls,
  form,
}: {
  messages: readonly M[];
  roles: ReadonlySet<string>;
  stripToolCalls: boolean;
  form: ChatMessageForm<M>;
}): { next: M[]; removed: number } {
  let removed = 0;
  const next: M[] = [];
  for (const message of messages) {
    const isDroppedRole = form
      .rolesOf(message)
      .some((role) => typeof role === "string" && roles.has(role));
    if (isDroppedRole) {
      removed++;
      continue;
    }

    if (stripToolCalls && form.hasToolCalls(message)) {
      removed++;
      next.push(form.withoutToolCalls(message));
      continue;
    }

    next.push(message);
  }
  return { next, removed };
}

const JSON_MESSAGE_FORM: ChatMessageForm<unknown> = {
  rolesOf: (message) => (isChatMessage(message) ? [message.role] : []),
  hasToolCalls: (message) => isChatMessage(message) && message.tool_calls != null,
  withoutToolCalls: (message) => {
    if (!isChatMessage(message)) return message;
    const { tool_calls: _dropped, ...rest } = message;
    return rest;
  },
};

/**
 * Remove message roles (and optionally assistant tool_calls) from JSON chat
 * conversations. `unchanged` when it is not a conversation or nothing was removed.
 * Pure contract function used by ingestion and read paths.
 */
export type ChatArrayRoleStrip =
  | { kind: "stripped"; json: string; removed: number }
  | { kind: "unchanged" };

export function stripRolesFromChatArrayJson(
  json: string,
  roles: ReadonlySet<string>,
  stripToolCalls: boolean,
): ChatArrayRoleStrip {
  if (roles.size === 0 && !stripToolCalls) {
    return { kind: "unchanged" };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return { kind: "unchanged" };
  }

  let messages: unknown[];
  let rewrap: (next: unknown[]) => unknown;
  if (Array.isArray(parsed)) {
    messages = parsed;
    rewrap = (next) => next;
  } else if (isChatMessage(parsed) && Array.isArray((parsed as { value?: unknown }).value)) {
    messages = (parsed as { value: unknown[] }).value;
    rewrap = (next) => ({ ...parsed, value: next });
  } else {
    return { kind: "unchanged" };
  }

  const { next, removed } = stripChatMessages({
    messages,
    roles,
    stripToolCalls,
    form: JSON_MESSAGE_FORM,
  });
  if (removed === 0) {
    return { kind: "unchanged" };
  }

  return { kind: "stripped", json: JSON.stringify(rewrap(next)), removed };
}

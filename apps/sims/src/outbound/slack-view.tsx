import {
  ConfirmButton,
  IconButton,
  IconRefresh,
  Panel,
  Section,
} from "@langwatch/design-system-internal";
import { SimEmpty, SimList, SimRefusal, SimSplit, useSimPoll } from "@langwatch/sim-console";
import { Fragment, useEffect } from "react";

import {
  clearSlack,
  fetchSlackChannels,
  fetchSlackConversation,
  type SlackChannel,
  type SlackMessage,
} from "./outbound-api.ts";
import { dayOfTs, MessageView } from "./slack-message.tsx";

/** The channel the sign-up cards land in: open first when the address names none. */
const DEFAULT_CHANNEL = "C0SIGNUPS";

const plural = ({ count, noun }: { count: number; noun: string }) =>
  `${count} ${noun}${count === 1 ? "" : "s"}`;

const channelTitle = (channel: SlackChannel) =>
  channel.kind === "webhook" ? `${channel.name} (webhook)` : `# ${channel.name}`;

/** The channel's messages oldest first, a day line wherever the day changes, as Slack does. */
const Conversation = ({
  app,
  messages,
  onOpenThread,
}: {
  app: string;
  messages: SlackMessage[];
  onOpenThread: (ts: string) => void;
}) => (
  <div className="slack-stream">
    {messages.map((message, index) => {
      const day = dayOfTs({ ts: message.ts });
      const previous = messages[index - 1];
      const newDay = previous === undefined || dayOfTs({ ts: previous.ts }) !== day;
      return (
        <Fragment key={message.ts}>
          {newDay ? <div className="slack-day">{day}</div> : null}
          <MessageView
            app={app}
            message={message}
            replies={message.replies.length}
            onOpenThread={() => onOpenThread(message.ts)}
          />
        </Fragment>
      );
    })}
  </div>
);

const Thread = ({
  app,
  parent,
  onClose,
}: {
  app: string;
  parent: SlackMessage;
  onClose: () => void;
}) => (
  <aside className="slack-thread" data-testid="slack-thread" aria-label="Thread">
    <div className="slack-thread-head">
      <strong>Thread</strong>
      <button type="button" className="slack-replies" onClick={onClose}>
        Close
      </button>
    </div>
    <MessageView app={app} message={parent} />
    <div className="slack-day">
      {parent.replies.length === 1 ? "1 reply" : `${parent.replies.length} replies`}
    </div>
    {parent.replies.map((reply) => (
      <MessageView key={reply.ts} app={app} message={reply} />
    ))}
  </aside>
);

const ConversationBody = ({
  app,
  error,
  messages,
  parent,
  onOpenThread,
  onCloseThread,
}: {
  app: string;
  error: string | undefined;
  messages: SlackMessage[];
  parent: SlackMessage | undefined;
  onOpenThread: (ts: string) => void;
  onCloseThread: () => void;
}) => {
  if (error !== undefined) return <SimRefusal message={error} />;
  if (messages.length === 0) {
    return (
      <SimEmpty
        title="Nothing posted here yet"
        hint="A sign-up with haven up +outbound posts its card to # new-signups."
      />
    );
  }
  return (
    <div className="slack-pane" data-thread={parent ? "open" : "closed"}>
      <Conversation app={app} messages={messages} onOpenThread={onOpenThread} />
      {parent ? <Thread app={app} parent={parent} onClose={onCloseThread} /> : null}
    </div>
  );
};

/**
 * Each Slack channel and webhook path as Slack would draw it, so a card can be seen and
 * screenshot at a stable address: #/slack/<channel id or webhook bot id>[/<thread ts>].
 */
export const SlackView = ({
  channel,
  thread,
  onOpen,
}: {
  channel: string;
  thread: string;
  onOpen: (target: { channel: string; thread: string }) => void;
}) => {
  const open = channel === "" ? DEFAULT_CHANNEL : channel;
  const channels = useSimPoll({ fetch: fetchSlackChannels });
  const conversation = useSimPoll({ fetch: () => fetchSlackConversation({ id: open }) });
  const { refresh } = conversation;
  useEffect(() => {
    void refresh();
  }, [open, refresh]);
  const list = channels.data?.channels ?? [];
  const app = conversation.data?.app ?? channels.data?.app ?? "LangWatch";
  const current = conversation.data?.channel.id === open ? conversation.data : undefined;
  const parent = current?.messages.find((message) => message.ts === thread);
  const clear = async () => {
    await clearSlack().catch(() => undefined);
    await Promise.all([channels.refresh(), conversation.refresh()]);
  };

  return (
    <Section
      title="Slack"
      description="What the stack posted to Slack, drawn the way Slack would: Web API channels and incoming-webhook paths."
      actions={
        <ConfirmButton
          label="Clear Slack"
          confirmLabel="Clear all"
          disabled={list.every((entry) => entry.messages === 0)}
          onConfirm={() => void clear()}
        />
      }
    >
      {channels.error ? (
        <SimRefusal message={channels.error.message} />
      ) : (
        <SimSplit
          list={
            <SimList
              title="Channels"
              meta={String(list.length)}
              actions={
                <IconButton
                  label="Refresh"
                  icon={<IconRefresh />}
                  size="sm"
                  onClick={() => void Promise.all([channels.refresh(), conversation.refresh()])}
                />
              }
              items={list}
              rowKey={(entry) => entry.id}
              selectedKey={open}
              onSelect={(id) => onOpen({ channel: id, thread: "" })}
              renderRow={(entry) => <span data-testid="slack-channel">{channelTitle(entry)}</span>}
              rowDescription={(entry) => (entry.archived ? `${entry.id} · archived` : entry.id)}
              rowMeta={(entry) => String(entry.messages)}
              empty={<SimEmpty title="No channels" />}
            />
          }
          detail={
            <Panel
              title={current ? channelTitle(current.channel) : open}
              meta={
                current ? plural({ count: current.messages.length, noun: "message" }) : undefined
              }
            >
              <ConversationBody
                app={app}
                error={conversation.error?.message}
                messages={current?.messages ?? []}
                parent={parent}
                onOpenThread={(ts) => onOpen({ channel: open, thread: ts })}
                onCloseThread={() => onOpen({ channel: open, thread: "" })}
              />
            </Panel>
          }
        />
      )}
    </Section>
  );
};

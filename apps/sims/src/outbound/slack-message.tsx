import { Badge } from "@langwatch/design-system-internal";
import { Temporal, toDate } from "@langwatch/time";

import type { SlackMessage, SlackReply } from "./outbound-api.ts";
import { Attachment, Blocks } from "./slack-blocks.tsx";
import { Mrkdwn } from "./slack-mrkdwn.tsx";

const timeFormat = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });
const dayFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "full" });

export const dateOfTs = ({ ts }: { ts: string }) =>
  toDate(Temporal.Instant.fromEpochMilliseconds(Math.floor(Number(ts.split(".")[0]) || 0) * 1_000));

export const dayOfTs = ({ ts }: { ts: string }) => dayFormat.format(dateOfTs({ ts }));

/** One message as Slack draws it: avatar, app name and time, then blocks or text, attachments. */
export const MessageView = ({
  app,
  message,
  replies,
  onOpenThread,
}: {
  app: string;
  message: SlackMessage | SlackReply;
  replies?: number;
  onOpenThread?: () => void;
}) => {
  const at = dateOfTs({ ts: message.ts });
  const hasBlocks = message.blocks !== undefined && message.blocks.length > 0;
  return (
    <article className="slack-message" data-testid="slack-message" data-ts={message.ts}>
      <span className="slack-avatar" aria-hidden>
        {app.slice(0, 1)}
      </span>
      <div className="slack-message-body">
        <div className="slack-message-head">
          <strong>{app}</strong>
          <Badge tone="neutral">APP</Badge>
          <time className="slack-time" dateTime={at.toISOString()} title={at.toISOString()}>
            {timeFormat.format(at)}
          </time>
        </div>
        {hasBlocks ? <Blocks blocks={message.blocks ?? []} /> : null}
        {!hasBlocks && message.text !== "" ? <Mrkdwn text={message.text} /> : null}
        {(message.attachments ?? []).map((raw, index) => (
          <Attachment key={index} raw={raw} />
        ))}
        {message.editedTs ? <span className="slack-edited">(edited)</span> : null}
        {replies !== undefined && replies > 0 ? (
          <button type="button" className="slack-replies" onClick={onOpenThread}>
            {replies === 1 ? "1 reply" : `${replies} replies`}
          </button>
        ) : null}
      </div>
    </article>
  );
};

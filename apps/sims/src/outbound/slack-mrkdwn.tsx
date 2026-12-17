import { Temporal, toDate } from "@langwatch/time";
import { Fragment, type ReactNode } from "react";

const ENTITIES: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">" };

/** Slack escapes only these three; everything else is literal. */
export const decodeEntities = (text: string) =>
  text.replaceAll(/&(?:amp|lt|gt);/gu, (entity) => ENTITIES[entity] ?? entity);

const timeFormat = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
/** Temporal.Instant's range; past it fromEpochMilliseconds throws. */
const MAX_INSTANT_MILLIS = 8.64e15;

/** `<!date^seconds^format|fallback>` as Slack prints it in the reader's own zone. */
const formatDate = ({ body }: { body: string }) => {
  const [head = "", fallback = ""] = body.split("|");
  const [, seconds = "", format = ""] = head.split("^");
  const epochSeconds = Number(seconds);
  const epochMillis = Math.floor(epochSeconds) * 1_000;
  if (seconds === "" || !(Math.abs(epochMillis) <= MAX_INSTANT_MILLIS)) return fallback;
  const at = toDate(Temporal.Instant.fromEpochMilliseconds(epochMillis));
  return format
    .replaceAll("{time}", timeFormat.format(at))
    .replaceAll(/\{date[a-z_]*\}/gu, dateFormat.format(at));
};

/** One `<...>`: a link, a mention, a channel, a date or a special mention. */
const angle = ({ body, key }: { body: string; key: string }): ReactNode => {
  const [target = "", label] = body.split("|");
  if (target.startsWith("!date^")) return formatDate({ body: body.slice(1) });
  if (target.startsWith("!")) return <strong key={key}>@{label ?? target.slice(1)}</strong>;
  if (target.startsWith("@")) return <strong key={key}>@{label ?? target.slice(1)}</strong>;
  if (target.startsWith("#")) return <strong key={key}>#{label ?? target.slice(1)}</strong>;
  const href = decodeEntities(target);
  return (
    <a key={key} href={href} target="_blank" rel="noreferrer">
      {decodeEntities(label ?? target)}
    </a>
  );
};

const INLINE =
  /<([^<>\n]+)>|`([^`\n]+)`|(?<![\p{L}\p{N}])\*([^*\n]+)\*(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])_([^_\n]+)_(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])~([^~\n]+)~(?![\p{L}\p{N}])/gu;

/** One line of mrkdwn: links, `code`, *bold*, _italic_ and ~strike~, nesting the last three. */
const inline = ({ text, prefix }: { text: string; prefix: string }): ReactNode[] => {
  const out: ReactNode[] = [];
  let at = 0;
  for (const match of text.matchAll(INLINE)) {
    const index = match.index;
    if (index > at) out.push(decodeEntities(text.slice(at, index)));
    const key = `${prefix}-${index}`;
    const [, link, code, bold, italic, strike] = match;
    if (link !== undefined) out.push(angle({ body: link, key }));
    else if (code !== undefined) out.push(<code key={key}>{decodeEntities(code)}</code>);
    else if (bold !== undefined)
      out.push(<strong key={key}>{inline({ text: bold, prefix: key })}</strong>);
    else if (italic !== undefined)
      out.push(<em key={key}>{inline({ text: italic, prefix: key })}</em>);
    else if (strike !== undefined)
      out.push(<s key={key}>{inline({ text: strike, prefix: key })}</s>);
    at = index + match[0].length;
  }
  if (at < text.length) out.push(decodeEntities(text.slice(at)));
  return out;
};

/** Slack mrkdwn as Slack draws it: lines, `>` quotes and ``` blocks, then the inline marks. */
export const Mrkdwn = ({ text }: { text: string }) => {
  const parts = text.split("```");
  return (
    <span className="slack-mrkdwn">
      {parts.map((part, index) =>
        index % 2 === 1 ? (
          <pre key={`pre-${index}`} className="slack-pre">
            {decodeEntities(part)}
          </pre>
        ) : (
          <Fragment key={`text-${index}`}>
            {part.split("\n").map((line, row) => {
              const key = `${index}-${row}`;
              const quoted = line.startsWith(">");
              const body = inline({ text: quoted ? line.slice(1) : line, prefix: key });
              return (
                <Fragment key={key}>
                  {row > 0 ? <br /> : null}
                  {quoted ? <span className="slack-quote">{body}</span> : body}
                </Fragment>
              );
            })}
          </Fragment>
        ),
      )}
    </span>
  );
};

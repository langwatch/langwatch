import type { CSSProperties } from "react";
import { z } from "zod";

import { Mrkdwn } from "./slack-mrkdwn.tsx";

const textSchema = z.object({ type: z.enum(["mrkdwn", "plain_text"]), text: z.string() });
type SlackText = z.infer<typeof textSchema>;

const buttonSchema = z.object({
  type: z.literal("button"),
  text: textSchema,
  url: z.string().optional(),
  style: z.enum(["primary", "danger"]).optional(),
});

const imageSchema = z.object({ type: z.literal("image"), alt_text: z.string().default("image") });

const blockSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("section"),
    text: textSchema.optional(),
    fields: textSchema.array().optional(),
    accessory: z.unknown().optional(),
  }),
  z.object({ type: z.literal("context"), elements: z.array(z.unknown()) }),
  z.object({ type: z.literal("actions"), elements: z.array(z.unknown()) }),
  z.object({ type: z.literal("divider") }),
  z.object({ type: z.literal("header"), text: textSchema }),
  z.object({
    type: z.literal("card"),
    title: textSchema.optional(),
    subtitle: textSchema.optional(),
    body: textSchema.optional(),
    actions: z.array(z.unknown()).optional(),
  }),
  z.object({ ...imageSchema.shape, title: textSchema.optional() }),
]);
type Block = z.infer<typeof blockSchema>;

const attachmentSchema = z.object({
  color: z.string().optional(),
  blocks: z.array(z.unknown()).optional(),
  pretext: z.string().optional(),
  title: z.string().optional(),
  text: z.string().optional(),
  footer: z.string().optional(),
  fields: z
    .object({ title: z.string().default(""), value: z.string().default("") })
    .array()
    .optional(),
});

/** Slack's named bar colours; anything else must be a hex colour or the bar stays neutral. */
const NAMED_COLOURS: Record<string, string> = {
  good: "#2EB67D",
  warning: "#ECB22E",
  danger: "#E01E5A",
};
const HEX = /^#?(?:[0-9a-f]{3}|[0-9a-f]{6})$/iu;

export const barColour = ({ color }: { color: string | undefined }) => {
  if (color === undefined) return undefined;
  const named = NAMED_COLOURS[color];
  if (named !== undefined) return named;
  if (!HEX.test(color)) return undefined;
  return color.startsWith("#") ? color : `#${color}`;
};

const Text = ({ text }: { text: SlackText }) =>
  text.type === "mrkdwn" ? <Mrkdwn text={text.text} /> : <>{text.text}</>;

const Unsupported = ({ type }: { type: string }) => (
  <span className="slack-unsupported">[{type} not drawn by outboundsim]</span>
);

const typeOf = (raw: unknown) => {
  const parsed = z.object({ type: z.string() }).safeParse(raw);
  return parsed.success ? parsed.data.type : "unknown";
};

const Element = ({ raw }: { raw: unknown }) => {
  const button = buttonSchema.safeParse(raw);
  if (button.success) {
    const { text, url, style } = button.data;
    const className = `slack-button${style ? ` slack-button-${style}` : ""}`;
    return url ? (
      <a
        className={className}
        href={url}
        target="_blank"
        rel="noreferrer"
        data-testid="slack-button"
      >
        {text.text}
      </a>
    ) : (
      <span className={className} data-testid="slack-button">
        {text.text}
      </span>
    );
  }
  const text = textSchema.safeParse(raw);
  if (text.success) return <Text text={text.data} />;
  const image = imageSchema.safeParse(raw);
  if (image.success) return <span className="slack-image">[{image.data.alt_text}]</span>;
  return <Unsupported type={typeOf(raw)} />;
};

const Elements = ({ list, className }: { list: unknown[]; className: string }) => (
  <div className={className}>
    {list.map((raw, index) => (
      <Element key={index} raw={raw} />
    ))}
  </div>
);

const BlockView = ({ block }: { block: Block }) => {
  switch (block.type) {
    case "section":
      return (
        <div className="slack-section" data-block="section">
          <div className="slack-section-body">
            {block.text ? <Text text={block.text} /> : null}
            {block.fields ? (
              <div className="slack-fields">
                {block.fields.map((field, index) => (
                  <div key={index}>
                    <Text text={field} />
                  </div>
                ))}
              </div>
            ) : null}
          </div>
          {block.accessory === undefined ? null : <Element raw={block.accessory} />}
        </div>
      );
    case "context":
      return <Elements list={block.elements} className="slack-context" />;
    case "actions":
      return <Elements list={block.elements} className="slack-actions" />;
    case "divider":
      return <hr className="slack-divider" />;
    case "header":
      return (
        <div className="slack-header">
          <Text text={block.text} />
        </div>
      );
    case "card":
      return (
        <div className="slack-card" data-block="card">
          {block.title ? (
            <strong>
              <Text text={block.title} />
            </strong>
          ) : null}
          {block.subtitle ? (
            <div className="slack-context">
              <Text text={block.subtitle} />
            </div>
          ) : null}
          {block.body ? <Text text={block.body} /> : null}
          {block.actions ? <Elements list={block.actions} className="slack-actions" /> : null}
        </div>
      );
    case "image":
      return <span className="slack-image">[{block.title?.text ?? block.alt_text}]</span>;
  }
};

/** Block Kit blocks as Slack lays them out; a block outboundsim cannot draw says so. */
export const Blocks = ({ blocks }: { blocks: unknown[] }) => (
  <div className="slack-blocks">
    {blocks.map((raw, index) => {
      const block = blockSchema.safeParse(raw);
      return block.success ? (
        <BlockView key={index} block={block.data} />
      ) : (
        <Unsupported key={index} type={typeOf(raw)} />
      );
    })}
  </div>
);

/** One attachment: the coloured bar on the left, then its blocks or its legacy fields. */
export const Attachment = ({ raw }: { raw: unknown }) => {
  const parsed = attachmentSchema.safeParse(raw);
  if (!parsed.success) return <Unsupported type="attachment" />;
  const { color, blocks, pretext, title, text, footer, fields } = parsed.data;
  const bar = barColour({ color });
  const style: CSSProperties | undefined = bar ? { backgroundColor: bar } : undefined;
  return (
    <div className="slack-attachment-wrap">
      {pretext ? <Mrkdwn text={pretext} /> : null}
      <div className="slack-attachment" data-testid="slack-attachment" data-colour={bar ?? ""}>
        <span className="slack-bar" style={style} />
        <div className="slack-attachment-body">
          {title ? <strong>{title}</strong> : null}
          {text ? <Mrkdwn text={text} /> : null}
          {fields ? (
            <div className="slack-fields">
              {fields.map((field, index) => (
                <div key={index}>
                  <strong>{field.title}</strong>
                  <br />
                  <Mrkdwn text={field.value} />
                </div>
              ))}
            </div>
          ) : null}
          {blocks ? <Blocks blocks={blocks} /> : null}
          {footer ? <div className="slack-context">{footer}</div> : null}
        </div>
      </div>
    </div>
  );
};

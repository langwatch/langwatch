import type { Named } from "@langwatch/module";
import { z } from "zod";

/** Langy's verdict on the news, written out on the card rather than left to a colour. */
export const INSIGHT_TONES = ["bad", "watch", "good"] as const;
export const insightToneSchema = z.enum(INSIGHT_TONES);
export type InsightTone = z.infer<typeof insightToneSchema>;

export const insightTitleSchema = z.string().trim().min(1).max(200);
/** Markdown-lite: paragraphs split on blank lines, a paragraph of only `**Header**` is a header. */
export const insightBodySchema = z.string().trim().min(1).max(20_000);
/** One word, shown as a chip, like an email label. */
export const insightTopicSchema = z.string().trim().min(1).max(40);
/** How many days the insight is expected to stay true before it drops to Stale. */
export const insightValidDaysSchema = z.number().int().min(1).max(90);
export const DEFAULT_INSIGHT_VALID_DAYS = 7;

/** The Langy answer an insight was saved from, so "Chat about it" can find its way back. */
const insightSourceSchemaDefinition = z.object({
  conversationId: z.string().min(1),
  messageId: z.string().min(1),
});
export interface InsightSourceSchema extends Named<typeof insightSourceSchemaDefinition> {}
export const insightSourceSchema: InsightSourceSchema = insightSourceSchemaDefinition;
export type InsightSource = z.infer<typeof insightSourceSchema>;

/** How an insight was filed: a person saving a Langy answer, or a scheduled run. */
export const INSIGHT_FILED_VIA = ["chat", "run"] as const;
export const insightFiledViaSchema = z.enum(INSIGHT_FILED_VIA);
export type InsightFiledVia = z.infer<typeof insightFiledViaSchema>;

/** Who reads an insight: its one owner, or every reader of the project (ADR-006, decision 11). */
export const INSIGHT_AUDIENCES = ["person", "team"] as const;
export const insightAudienceSchema = z.enum(INSIGHT_AUDIENCES);
export type InsightAudience = z.infer<typeof insightAudienceSchema>;

const turnSourceRefValueSchema = z.string().min(1).max(256);

/**
 * The source of the Langy turn that filed an insight, stamped by the server, never by the model.
 * A ref is strict: a key dropped while parsing would make two sources one and renew the wrong
 * insight. @see modules/insight/adrs/006-team-feed.md decision 15
 */
const insightTurnSourceSchemaDefinition = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("evaluation_investigation"),
    ref: z.strictObject({
      monitorId: turnSourceRefValueSchema,
      idempotencyKey: turnSourceRefValueSchema,
    }),
  }),
]);
export interface InsightTurnSourceSchema extends Named<typeof insightTurnSourceSchemaDefinition> {}
export const insightTurnSourceSchema: InsightTurnSourceSchema = insightTurnSourceSchemaDefinition;
export type InsightTurnSource = z.infer<typeof insightTurnSourceSchema>;
export type InsightTurnSourceKind = InsightTurnSource["kind"];

/** The team Langy turn a team filing comes from: what its source is read by, and posted back to. */
const insightFilingTurnSchemaDefinition = z.object({
  conversationId: z.string().min(1),
  turnId: z.string().min(1),
});
export interface InsightFilingTurnSchema extends Named<typeof insightFilingTurnSchemaDefinition> {}
export const insightFilingTurnSchema: InsightFilingTurnSchema = insightFilingTurnSchemaDefinition;
export type InsightFilingTurn = z.infer<typeof insightFilingTurnSchema>;

const pointerIdSchema = z.string().min(1).max(200);
const pointerNameSchema = z.string().trim().min(1).max(200);

/**
 * The board and widget an insight came from. Only a pointer: nothing checks that either
 * exists, and the names are kept as filed, so the card still says where it came from once
 * the board or the widget is gone.
 */
const insightBoardSchemaDefinition = z.object({
  id: pointerIdSchema,
  name: pointerNameSchema,
  widget: z.object({ id: pointerIdSchema, name: pointerNameSchema }).nullable(),
});
export interface InsightBoardSchema extends Named<typeof insightBoardSchemaDefinition> {}
export const insightBoardSchema: InsightBoardSchema = insightBoardSchemaDefinition;
export type InsightBoard = z.infer<typeof insightBoardSchema>;

/** Epoch milliseconds: past 32 bits, and float32 in a generated client loses digits. */
const EPOCH_MILLISECONDS = { format: "int64" } as const;
/** A finite number, published as a 64-bit float so a generated client keeps its precision. */
const DOUBLE = { format: "double" } as const;

/** Epoch milliseconds, published as a 64-bit integer. */
const epochMillisecondsSchema = z.number().int().meta(EPOCH_MILLISECONDS);

const MAX_REPLAY_PARAMETERS = 32;
const replayParameterValueSchema = z.union([
  z.string().max(4_000),
  z.number().finite().meta(DOUBLE),
  z.boolean(),
]);

/** A chart's axis title is a few words: a longer one would crowd the axis it names. */
export const INSIGHT_CHART_LABEL_MAX = 40;

/**
 * An axis title Langy wrote for the evidence chart: what is measured, with its unit in
 * brackets ("Slowest answers (seconds)"). Untrusted words, so one line and no link.
 */
export const insightChartLabelSchema = z
  .string()
  .overwrite(stripToOneLine)
  .trim()
  .min(1)
  .max(INSIGHT_CHART_LABEL_MAX, { abort: true })
  .refine(namesNoLink, { error: "A chart's axis label may not hold a link" });

/**
 * The evidence, kept as what to run and never as results: the fixed window the query read
 * and the values in force when the insight was filed. A relative period would slide, and
 * the chart would stop matching the text.
 */
const insightReplaySchemaDefinition = z
  .object({
    /** Epoch milliseconds. The window is half-open: `[start, end)`. */
    start: z.number().int().nonnegative().meta(EPOCH_MILLISECONDS),
    end: z.number().int().positive().meta(EPOCH_MILLISECONDS),
    /** The datapoint step the query read with, in seconds. */
    granularitySeconds: z.number().int().positive(),
    /** The board's period as it was set ("Last 30 days"), for the line under the chart. */
    period: z.string().trim().min(1).max(80).nullable(),
    /** The query's named parameter values; empty when it takes none. */
    parameters: z
      .record(z.string().min(1).max(64), replayParameterValueSchema)
      .refine((parameters) => Object.keys(parameters).length <= MAX_REPLAY_PARAMETERS, {
        error: `At most ${MAX_REPLAY_PARAMETERS} parameter values are kept with an insight`,
      }),
    /** The value axis title; with none the chart names the measure from its column. */
    yLabel: insightChartLabelSchema.nullish(),
    /** The other axis title; with none a time axis stays bare, another is named for its column. */
    xLabel: insightChartLabelSchema.nullish(),
  })
  .refine(({ start, end }) => end > start, {
    path: ["end"],
    error: "The window must end after it starts",
  });
export interface InsightReplaySchema extends Named<typeof insightReplaySchemaDefinition> {}
export const insightReplaySchema: InsightReplaySchema = insightReplaySchemaDefinition;
export type InsightReplay = z.infer<typeof insightReplaySchema>;

/** At most this many actions ride on one insight; the first is the primary one. */
export const MAX_INSIGHT_ACTIONS = 3;
export const INSIGHT_ACTION_LABEL_MAX = 40;
export const INSIGHT_ACTION_PROMPT_MAX = 1_000;
export const INSIGHT_DRAFT_MAX = 4_000;
export const INSIGHT_DRAFT_HEADER_MAX = 200;
export const INSIGHT_COMMENT_MAX = 2_000;
/** The postpone menu's choices, in days; the server turns one into a date. */
export const INSIGHT_POSTPONE_DAYS = [1, 3, 7] as const;

/** A stored action's id, minted by the module from its words. */
export const INSIGHT_ACTION_ID_PATTERN = /^a_[0-9a-f]{10}$/;
/** Minted by the browser per click and reused on a retry of that click. */
export const INSIGHT_CLICK_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

const REFUSED_SCHEME_NAMES = ["javascript", "data", "vbscript", "file", "mailto", "ftp"];
/**
 * Refused whatever follows, from a word's start: `metadata:x`, `trace.data:x`, `meta-data:x`,
 * `span/data:x` and `user_data:x` stay words. A browser drops a tab, so one may split the scheme.
 */
const REFUSED_SCHEME = new RegExp(
  `(?<![\\p{L}\\p{N}._/-])(?:${REFUSED_SCHEME_NAMES.map((name) => name.split("").join("\\t*")).join("|")})\\t*:\\t*\\S`,
  "iu",
);
/**
 * Any scheme before two slashes. No word start: a scheme past the bound still matches by its tail.
 * One slash is words: `path:/api/v1`, `C:/Users/x`. `http(s):/x` is left to the address scan.
 */
const SCHEME_BEFORE_SLASH = /([a-z][a-z0-9+.-]{0,31}):[/\\]{2}/gi;
/**
 * `http(s):`, `www.`, or `//` at a word's start or after `(<[:` or a quote (`:` catches
 * `_https://x`, which `\b` misses). `a//b` is words.
 */
const SCHEME_OR_SLASHES = String.raw`\bhttps?:(?=[\S\t])|(?<![^\s(<["'\x60:])[/\\]{2}\S|\bwww\.`;
/** A host's dot: IDNA reads the ideographic and fullwidth stops as `.`. */
const HOST_DOT = String.raw`[.\u3002\uFF0E\uFF61]`;
/**
 * `label.label`, no space at the dot, ending in 2 to 24 letters or punycode: a host, bare or with
 * a port, path or query. Accepted cost: dotted names such as `node.js` or `trace.cost` read as one.
 */
const DOTTED_HOST = String.raw`(?:[\p{L}\p{N}-]{1,63}${HOST_DOT}){1,8}(?:\p{L}{2,24}|xn--[\p{L}\p{N}-]{1,59})(?![\p{L}\p{N}-])`;
const IPV4 = String.raw`(?<!\d)\d{1,3}(?:\.\d{1,3}){3}(?!\d)`;
const HEX = "[0-9a-f]{1,4}";
/** Bracketed (`[::1]`), compressed (`fe80::1`, `::1`) or all eight groups; `12:30` is a time. */
const IPV6 = String.raw`\[[0-9a-f.]*:[0-9a-f.]*:[0-9a-f:.%]*\]|(?<![\p{L}\p{N}:])(?:${HEX}(?::${HEX}){0,6}::(?:${HEX}(?::${HEX}){0,6})?|::${HEX}(?::${HEX}){0,6}|(?:${HEX}:){7}${HEX})(?![\p{L}\p{N}:])`;
const WEB_ADDRESS = new RegExp([SCHEME_OR_SLASHES, DOTTED_HOST, IPV4, IPV6].join("|"), "iu");
const WEB_SCHEMES: ReadonlySet<string> = new Set(["http", "https"]);

/** Read without tabs, which a browser drops: `evil<TAB>scheme://x` is `evilscheme://x`. */
function namesRefusedScheme(words: string): boolean {
  return (
    REFUSED_SCHEME.test(words) ||
    [...words.replaceAll("\t", "").matchAll(SCHEME_BEFORE_SLASH)].some(
      ([, scheme = ""]) => !WEB_SCHEMES.has(scheme.toLowerCase()),
    )
  );
}

/** Words Langy wrote after reading customer data may name no web address and no scheme at all. */
function namesNoLink(words: string): boolean {
  return !namesRefusedScheme(words) && !WEB_ADDRESS.test(words);
}

const NO_LINK = { error: "An insight's action or draft may not hold a link" };
/** `.max()` alone does not stop a later `.refine()`, which would scan the whole oversize field. */
const STOP_AT_THE_CAP = { abort: true };

/** One line of words: every control, invisible format and line or paragraph separator dropped. */
function stripToOneLine(words: string): string {
  return words.replaceAll(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "");
}

/**
 * A title as framing text quotes it: one line, its double quotes made single, so a title cannot
 * close the quote around it or start a line of its own.
 */
export function quotableInsightTitle({ title }: { title: string }): string {
  return stripToOneLine(title)
    .replaceAll(/["\u201C\u201D\u201E\u201F\u00AB\u00BB]/gu, "'")
    .trim();
}

/** Keeps line breaks and tabs; drops every other control character and every format character. */
export function stripToText(words: string): string {
  return words.replaceAll(/[^\P{Cc}\n\t]|\p{Cf}/gu, "");
}

/**
 * An action Langy proposes with a finding: untrusted. A button label and the prompt a click
 * sends; an empty prompt makes the action a dismiss that sends nothing. Invisible format
 * characters are dropped, as they could hide a link from the check and bidi-flip the card.
 */
const insightActionInputSchemaDefinition = z.object({
  label: z
    .string()
    .overwrite(stripToOneLine)
    .trim()
    .min(1)
    .max(INSIGHT_ACTION_LABEL_MAX, STOP_AT_THE_CAP)
    .refine(namesNoLink, NO_LINK),
  prompt: z
    .string()
    .overwrite(stripToText)
    .trim()
    .max(INSIGHT_ACTION_PROMPT_MAX, STOP_AT_THE_CAP)
    .refine(namesNoLink, NO_LINK),
});
export interface InsightActionInputSchema extends Named<
  typeof insightActionInputSchemaDefinition
> {}
export const insightActionInputSchema: InsightActionInputSchema =
  insightActionInputSchemaDefinition;
export type InsightActionInput = z.infer<typeof insightActionInputSchema>;

/** A stored action: checked words and an id the module minted from them. */
const insightActionSchemaDefinition = z.object({
  id: z.string().regex(INSIGHT_ACTION_ID_PATTERN),
  label: z.string().min(1).max(INSIGHT_ACTION_LABEL_MAX),
  /** Empty: the action marks the insight done and sends nothing. */
  prompt: z.string().max(INSIGHT_ACTION_PROMPT_MAX),
});
export interface InsightActionSchema extends Named<typeof insightActionSchemaDefinition> {}
export const insightActionSchema: InsightActionSchema = insightActionSchemaDefinition;
export type InsightAction = z.infer<typeof insightActionSchema>;

/** A draft's body: line breaks and tabs kept, trimmed, capped. */
const insightDraftBodySchema = z
  .string()
  .overwrite(stripToText)
  .trim()
  .min(1)
  .max(INSIGHT_DRAFT_MAX, STOP_AT_THE_CAP);

/**
 * Untrusted text the next step would send, shown on the card for the person to read first, and
 * a header naming where it goes. A missing or blank header reads as none.
 */
const insightDraftInputSchemaDefinition = z
  .object({
    body: insightDraftBodySchema.refine(namesNoLink, NO_LINK),
    header: z
      .string()
      .overwrite(stripToOneLine)
      .trim()
      .max(INSIGHT_DRAFT_HEADER_MAX, STOP_AT_THE_CAP)
      .refine(namesNoLink, NO_LINK)
      .nullish(),
  })
  .transform(({ body, header }) => ({ body, header: header || null }));
export interface InsightDraftInputSchema extends Named<typeof insightDraftInputSchemaDefinition> {}
export const insightDraftInputSchema: InsightDraftInputSchema = insightDraftInputSchemaDefinition;
export type InsightDraftInput = z.input<typeof insightDraftInputSchema>;

const insightDraftSchemaDefinition = z.object({
  body: z.string().min(1).max(INSIGHT_DRAFT_MAX),
  header: z.string().min(1).max(INSIGHT_DRAFT_HEADER_MAX).nullable(),
});
export interface InsightDraftSchema extends Named<typeof insightDraftSchemaDefinition> {}
export const insightDraftSchema: InsightDraftSchema = insightDraftSchemaDefinition;
export type InsightDraft = z.infer<typeof insightDraftSchema>;

/** One insight as its owner sees it: the record plus their own seen, done and kept state. */
const insightEntrySchemaDefinition = z.object({
  id: z.string(),
  title: z.string(),
  body: z.string(),
  tone: insightToneSchema,
  topic: z.string().nullable(),
  validDays: z.number().int(),
  /** The LangWatchQL query behind the insight, its evidence. */
  lwql: z.string().nullable(),
  /** The fixed window and values `lwql` replays with; null when it was filed without one. */
  replay: insightReplaySchema.nullable(),
  source: insightSourceSchema.nullable(),
  /** The source of the turn that filed it; null when that turn had none. */
  turnSource: insightTurnSourceSchema.nullable(),
  board: insightBoardSchema.nullable(),
  filedVia: insightFiledViaSchema,
  /** "team": every reader of the project reads it, and `ownerUserId` is null. */
  audience: insightAudienceSchema,
  /** The one person who reads it; null on a team insight, or where nobody can. */
  ownerUserId: z.string().nullable(),
  filedByUserId: z.string().nullable(),
  /** The key a daily run matches a repeated finding by; null when it was saved from a chat. */
  findingKey: z.string().nullable(),
  /** What the card offers, the primary one first; empty when the run proposed none. */
  actions: z.array(insightActionSchema),
  draft: insightDraftSchema.nullable(),
  /** Epoch milliseconds. */
  filedAt: epochMillisecondsSchema,
  /** When a later run last found it still true; null until one did. */
  renewedAt: epochMillisecondsSchema.nullable(),
  seenAt: epochMillisecondsSchema.nullable(),
  archivedAt: epochMillisecondsSchema.nullable(),
  keptAt: epochMillisecondsSchema.nullable(),
  /** Out of the reader's Inbox until then, epoch milliseconds; null when not postponed. */
  postponedUntil: epochMillisecondsSchema.nullable(),
});
export interface InsightEntrySchema extends Named<typeof insightEntrySchemaDefinition> {}
export const insightEntrySchema: InsightEntrySchema = insightEntrySchemaDefinition;
export type InsightEntry = z.infer<typeof insightEntrySchema>;

/** The insight itself with nobody's state on it: what a read standing for no person answers. */
const insightRecordSchemaDefinition = insightEntrySchemaDefinition.omit({
  seenAt: true,
  archivedAt: true,
  keptAt: true,
  postponedUntil: true,
});
export interface InsightRecordSchema extends Named<typeof insightRecordSchemaDefinition> {}
export const insightRecordSchema: InsightRecordSchema = insightRecordSchemaDefinition;
export type InsightRecord = z.infer<typeof insightRecordSchema>;

const insightProjectScopeSchemaDefinition = z.object({ projectId: z.string().min(1) });
export interface InsightProjectScopeSchema extends Named<
  typeof insightProjectScopeSchemaDefinition
> {}
export const insightProjectScopeSchema: InsightProjectScopeSchema =
  insightProjectScopeSchemaDefinition;

/** What a member's press records: a card's action, or a comment, which names no action. */
export const INSIGHT_ACTED_KINDS = ["action", "comment"] as const;
export const insightActedKindSchema = z.enum(INSIGHT_ACTED_KINDS);
export type InsightActedKind = z.infer<typeof insightActedKindSchema>;

/** A member's reaction to a team insight, whichever of the three they did last. */
export const INSIGHT_REACTIONS = ["kept", "done", "postponed"] as const;
export const insightReactionKindSchema = z.enum(INSIGHT_REACTIONS);
export type InsightReactionKind = z.infer<typeof insightReactionKindSchema>;

/** One member's opened, reacted and acted on one team insight (ADR-006, decision 14). */
const insightReactionSchemaDefinition = z.object({
  userId: z.string(),
  /** When they first opened it, epoch milliseconds; null until they did. */
  openedAt: epochMillisecondsSchema.nullable(),
  reaction: insightReactionKindSchema.nullable(),
  reactedAt: epochMillisecondsSchema.nullable(),
  /** While `reaction` is "postponed": out of their feed until then. */
  postponedUntil: epochMillisecondsSchema.nullable(),
  /** Their last press or comment; null until they made one. */
  actedAt: epochMillisecondsSchema.nullable(),
  actionKind: insightActedKindSchema.nullable(),
  /** The action their last press named; null for a comment. */
  actionId: z.string().nullable(),
});
export interface InsightReactionSchema extends Named<typeof insightReactionSchemaDefinition> {}
export const insightReactionSchema: InsightReactionSchema = insightReactionSchemaDefinition;
export type InsightReaction = z.infer<typeof insightReactionSchema>;

/** A team insight and its members' reactions; a member who did nothing on it is not listed. */
const insightReactionsSchemaDefinition = z.object({
  insightId: z.string(),
  members: z.array(insightReactionSchema),
});
export interface InsightReactionsSchema extends Named<typeof insightReactionsSchemaDefinition> {}
export const insightReactionsSchema: InsightReactionsSchema = insightReactionsSchemaDefinition;
export type InsightReactions = z.infer<typeof insightReactionsSchema>;

/** Each filter narrows the project's team insights; at most the newest 500 are read. */
const getInsightReactionsInputSchemaDefinition = z.object({
  ...insightProjectScopeSchema.shape,
  insightIds: z.array(z.string().min(1)).min(1).max(200).optional(),
  source: insightTurnSourceSchema.optional(),
});
export interface GetInsightReactionsInputSchema extends Named<
  typeof getInsightReactionsInputSchemaDefinition
> {}
export const getInsightReactionsInputSchema: GetInsightReactionsInputSchema =
  getInsightReactionsInputSchemaDefinition;
export type GetInsightReactionsInput = z.infer<typeof getInsightReactionsInputSchema>;

/** `source` is a turn source; the name `source` on an insight is the chat answer it came from. */
const findInsightsBySourceInputSchemaDefinition = z.object({
  ...insightProjectScopeSchema.shape,
  source: insightTurnSourceSchema,
});
export interface FindInsightsBySourceInputSchema extends Named<
  typeof findInsightsBySourceInputSchemaDefinition
> {}
export const findInsightsBySourceInputSchema: FindInsightsBySourceInputSchema =
  findInsightsBySourceInputSchemaDefinition;
export type FindInsightsBySourceInput = z.infer<typeof findInsightsBySourceInputSchema>;

const fileInsightInputSchemaDefinition = z
  .object({
    ...insightProjectScopeSchema.shape,
    title: insightTitleSchema,
    body: insightBodySchema,
    tone: insightToneSchema,
    topic: insightTopicSchema.optional(),
    validDays: insightValidDaysSchema.default(DEFAULT_INSIGHT_VALID_DAYS),
    lwql: z.string().trim().min(1).max(20_000).optional(),
    replay: insightReplaySchema.optional(),
    source: insightSourceSchema.optional(),
    board: insightBoardSchema.optional(),
  })
  .refine(({ lwql, replay }) => replay === undefined || lwql !== undefined, {
    path: ["replay"],
    error: "A window needs the query it replays",
  });
export interface FileInsightInputSchema extends Named<typeof fileInsightInputSchemaDefinition> {}
export const fileInsightInputSchema: FileInsightInputSchema = fileInsightInputSchemaDefinition;
export type FileInsightInput = z.infer<typeof fileInsightInputSchema>;

/**
 * A team Langy turn's filing: the turn it comes from and the actions Langy proposes, unchecked.
 * One bad action refuses the filing whole (ADR-006, decision 5).
 */
export type FileTeamInsightInput = FileInsightInput & {
  turn: InsightFilingTurn;
  actions?: readonly unknown[];
};

const insightScopeSchemaDefinition = z.object({
  ...insightProjectScopeSchema.shape,
  insightId: z.string().min(1),
});
export interface InsightScopeSchema extends Named<typeof insightScopeSchemaDefinition> {}
export const insightScopeSchema: InsightScopeSchema = insightScopeSchemaDefinition;
export type InsightScope = z.infer<typeof insightScopeSchema>;

/** `GET /api/insights/:insightId`: the project is the key's, so the path names only the insight. */
const insightRestParamsSchemaDefinition = insightScopeSchemaDefinition.pick({ insightId: true });
export interface InsightRestParamsSchema extends Named<typeof insightRestParamsSchemaDefinition> {}
export const insightRestParamsSchema: InsightRestParamsSchema = insightRestParamsSchemaDefinition;

export const MARK_INSIGHTS_SEEN_MAX = 200;

/** A folder visit marks what it shows; capped so one call stays one small batch. */
const markInsightsSeenInputSchemaDefinition = z.object({
  ...insightProjectScopeSchema.shape,
  insightIds: z.array(z.string().min(1)).min(1).max(MARK_INSIGHTS_SEEN_MAX),
});
export interface MarkInsightsSeenInputSchema extends Named<
  typeof markInsightsSeenInputSchemaDefinition
> {}
export const markInsightsSeenInputSchema: MarkInsightsSeenInputSchema =
  markInsightsSeenInputSchemaDefinition;
export type MarkInsightsSeenInput = z.infer<typeof markInsightsSeenInputSchema>;

const clickIdSchema = z.string().regex(INSIGHT_CLICK_ID_PATTERN);

/**
 * One click on an action: ids, and the draft as the person edited it. Strict, so a request that
 * carries a prompt is refused: the module reads the stored prompt. The edited draft may hold a
 * link, as a comment may: it is the person's own words, sent as them.
 */
const runInsightActionInputSchemaDefinition = z
  .object({
    ...insightScopeSchema.shape,
    actionId: z.string().regex(INSIGHT_ACTION_ID_PATTERN),
    clickId: clickIdSchema,
    editedDraft: insightDraftBodySchema.optional(),
  })
  .strict();
export interface RunInsightActionInputSchema extends Named<
  typeof runInsightActionInputSchemaDefinition
> {}
export const runInsightActionInputSchema: RunInsightActionInputSchema =
  runInsightActionInputSchemaDefinition;
export type RunInsightActionInput = z.infer<typeof runInsightActionInputSchema>;

/** `queued`: Langy was busy in the conversation and will read the message after its turn. */
export const INSIGHT_LANGY_POST_STATUSES = ["started", "queued"] as const;

const insightLangyPostShape = {
  status: z.enum(INSIGHT_LANGY_POST_STATUSES),
  turnId: z.string(),
  conversationId: z.string(),
};

/** A click either posted the prompt to Langy, or, on an empty prompt, only marked it done. */
const insightActionRunSchemaDefinition = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("sent"), ...insightLangyPostShape }),
  z.object({ outcome: z.literal("dismissed") }),
]);
export interface InsightActionRunSchema extends Named<typeof insightActionRunSchemaDefinition> {}
export const insightActionRunSchema: InsightActionRunSchema = insightActionRunSchemaDefinition;
export type InsightActionRun = z.infer<typeof insightActionRunSchema>;

/** A comment is a message to Langy about the insight, as the person; it is not stored on it. */
const commentOnInsightInputSchemaDefinition = z
  .object({
    ...insightScopeSchema.shape,
    clickId: clickIdSchema,
    text: z.string().overwrite(stripToText).trim().min(1).max(INSIGHT_COMMENT_MAX, STOP_AT_THE_CAP),
  })
  .strict();
export interface CommentOnInsightInputSchema extends Named<
  typeof commentOnInsightInputSchemaDefinition
> {}
export const commentOnInsightInputSchema: CommentOnInsightInputSchema =
  commentOnInsightInputSchemaDefinition;
export type CommentOnInsightInput = z.infer<typeof commentOnInsightInputSchema>;

const insightCommentSentSchemaDefinition = z.object(insightLangyPostShape);
export interface InsightCommentSentSchema extends Named<
  typeof insightCommentSentSchemaDefinition
> {}
export const insightCommentSentSchema: InsightCommentSentSchema =
  insightCommentSentSchemaDefinition;
export type InsightCommentSent = z.infer<typeof insightCommentSentSchema>;

const postponeInsightInputSchemaDefinition = z.object({
  ...insightScopeSchema.shape,
  days: z.literal(INSIGHT_POSTPONE_DAYS),
});
export interface PostponeInsightInputSchema extends Named<
  typeof postponeInsightInputSchemaDefinition
> {}
export const postponeInsightInputSchema: PostponeInsightInputSchema =
  postponeInsightInputSchemaDefinition;
export type PostponeInsightInput = z.infer<typeof postponeInsightInputSchema>;

/** The person a click or a comment runs as, from the browser session. */
export type InsightClicker = Readonly<{
  userId: string;
  name: string | null;
  email: string | null;
}>;

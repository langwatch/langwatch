import type { RestCredentialPrincipal } from "@langwatch/authorization";
/**
 * What a LangWatchQL statement says, read once by the analytics module's own parser: the view it
 * reads, the top-level AND chain of its WHERE as conditions, and its projection. A consumer
 * matches the conditions against its own vocabulary and never parses SQL itself (ADR-235).
 */
import type { Named } from "@langwatch/module";
import { z } from "zod";

/** A literal value as the statement wrote it; a tuple keeps its members. */
export type LangWatchQLLiteral = string | number | boolean | null | LangWatchQLLiteral[];

const langWatchQLLiteralSchema: z.ZodType<LangWatchQLLiteral> = z.lazy(() =>
  z.union([z.string(), z.number(), z.boolean(), z.null(), z.array(langWatchQLLiteralSchema)]),
);

/**
 * One expression of a condition. `call` covers operators too (`equals`, `and`, `arrayElement` for
 * `Attributes['key']`); `other` is anything the description does not break down, kept as text.
 */
export type LangWatchQLExpression =
  | Readonly<{ kind: "column"; name: string }>
  | Readonly<{ kind: "literal"; value: LangWatchQLLiteral }>
  | Readonly<{ kind: "parameter"; name: string; type: string }>
  | Readonly<{ kind: "call"; name: string; arguments: readonly LangWatchQLExpression[] }>
  | Readonly<{
      kind: "subquery";
      view: string | null;
      columns: readonly string[];
      conditions: readonly LangWatchQLCondition[];
      /** Set when LIMIT, OFFSET, LIMIT BY, HAVING or QUALIFY cuts rows past the conditions. */
      narrowed?: boolean;
    }>
  | Readonly<{ kind: "other"; text: string }>;

/** One conjunct of a WHERE's top-level AND chain: its source text and its structure. */
export type LangWatchQLCondition = Readonly<{
  text: string;
  expression: LangWatchQLExpression;
}>;

const langWatchQLExpressionSchema: z.ZodType<LangWatchQLExpression> = z.lazy(() =>
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("column"), name: z.string() }),
    z.object({ kind: z.literal("literal"), value: langWatchQLLiteralSchema }),
    z.object({ kind: z.literal("parameter"), name: z.string(), type: z.string() }),
    z.object({
      kind: z.literal("call"),
      name: z.string(),
      arguments: z.array(langWatchQLExpressionSchema),
    }),
    z.object({
      kind: z.literal("subquery"),
      view: z.string().nullable(),
      columns: z.array(z.string()),
      conditions: z.array(langWatchQLConditionSchema),
      narrowed: z.boolean().optional(),
    }),
    z.object({ kind: z.literal("other"), text: z.string() }),
  ]),
);

export const langWatchQLConditionSchema: z.ZodType<LangWatchQLCondition> = z.lazy(() =>
  z.object({ text: z.string(), expression: langWatchQLExpressionSchema }),
);

/** One projected item: the alias a variable is named by, and the app function it calls. */
const langWatchQLSelectionSchemaDefinition = z
  .object({
    text: z.string(),
    alias: z.string().nullable(),
    appFunction: z.string().nullable(),
  })
  .strict();
export interface LangWatchQLSelectionSchema extends Named<
  typeof langWatchQLSelectionSchemaDefinition
> {}
export const langWatchQLSelectionSchema: LangWatchQLSelectionSchema =
  langWatchQLSelectionSchemaDefinition;
export type LangWatchQLSelection = z.infer<typeof langWatchQLSelectionSchema>;

/** Why a statement was refused, in the validator's own codes plus the description's. */
const langWatchQLStatementIssueSchemaDefinition = z
  .object({
    code: z.string(),
    message: z.string(),
    at: z.object({ line: z.number(), column: z.number() }).strict().optional(),
    /** What the project lacks to read it: `input`, `output` or a permission; absent otherwise. */
    missingGates: z.array(z.string()).optional(),
  })
  .strict();
export interface LangWatchQLStatementIssueSchema extends Named<
  typeof langWatchQLStatementIssueSchemaDefinition
> {}
export const langWatchQLStatementIssueSchema: LangWatchQLStatementIssueSchema =
  langWatchQLStatementIssueSchemaDefinition;
export type LangWatchQLStatementIssue = z.infer<typeof langWatchQLStatementIssueSchema>;

/** The codes the description adds to the validator's. */
export const LANGWATCH_QL_DESCRIPTION_ISSUE = {
  /** A column the statement's view does not have. */
  unknownColumn: "UNKNOWN_COLUMN",
  /** Not one SELECT reading one view: a UNION, a join, or a FROM that is not a view. */
  notOneView: "NOT_ONE_VIEW",
} as const;

const langWatchQLStatementDescriptionSchemaDefinition = z.discriminatedUnion("valid", [
  z
    .object({
      valid: z.literal(true),
      /** The one view the statement reads. */
      view: z.string(),
      conditions: z.array(langWatchQLConditionSchema),
      selections: z.array(langWatchQLSelectionSchema),
      parameters: z.array(z.object({ name: z.string(), type: z.string() }).strict()),
      /** Whether the statement names its own top-level LIMIT, OFFSET or LIMIT BY. */
      hasLimit: z.boolean(),
      /** The GROUP BY expressions as written, `ALL` for GROUP BY ALL; absent without one. */
      groupBy: z.array(z.string()).optional(),
      /** The HAVING and QUALIFY conditions as written, which filter after WHERE; absent without. */
      afterWhere: z.array(z.string()).optional(),
    })
    .strict(),
  z
    .object({
      valid: z.literal(false),
      issues: z.array(langWatchQLStatementIssueSchema).min(1),
    })
    .strict(),
]);
export interface LangWatchQLStatementDescriptionSchema extends Named<
  typeof langWatchQLStatementDescriptionSchemaDefinition
> {}
export const langWatchQLStatementDescriptionSchema: LangWatchQLStatementDescriptionSchema =
  langWatchQLStatementDescriptionSchemaDefinition;
export type LangWatchQLStatementDescription = z.infer<typeof langWatchQLStatementDescriptionSchema>;

/** Who saves a statement a background job then runs as the project: a member or a credential. */
export type LangWatchQLStatementSaver =
  | Readonly<{ userId: string }>
  | Readonly<{ credential: RestCredentialPrincipal }>;

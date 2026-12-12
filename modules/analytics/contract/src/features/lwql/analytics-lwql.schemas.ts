/**
 * The wire shape of one submitted LangWatchQL statement, shared by the
 * workbench's tRPC mutation and `POST /api/v1/query`. The ceiling and the
 * accepted steps ARE the published contract, so both doors read one copy.
 */
import { authzPermissionSchema, type RestKeyDoorPrincipal } from "@langwatch/authorization";
import { defineMiddlewareContext, type Named } from "@langwatch/module";
import { z } from "zod";

import {
  isLangWatchQLSurfaceParameter,
  isLangWatchQLTimeZone,
  isLangWatchQLTimeZoneName,
  LWQL_ACCEPTED_GRANULARITY_STEPS,
} from "./analytics.lwql-time-window.ts";
import {
  lwqlTimeWindowSchema,
  traceSourcesSchema,
  type LangWatchQLProtections,
} from "./analytics.lwql.ts";
import {
  LWQL_MAX_MEMBER_PROJECTS,
  LWQL_MAX_NAMED_PROJECTS,
  MAX_LWQL_LENGTH,
} from "./langwatch-ql-limits.ts";

/**
 * The caller-specific content gates the catalog understands, as a value a
 * transport can carry across a boundary. Annotated with the type it stands for,
 * so the two stop compiling together rather than drifting apart.
 */
export const langWatchQLProtectionsSchema: z.ZodType<LangWatchQLProtections> = z
  .object({
    canSeeCosts: z.boolean().nullable().optional(),
    canSeeCapturedInput: z.boolean().nullable().optional(),
    canSeeCapturedOutput: z.boolean().nullable().optional(),
    catalogue: z.object({ permissions: z.array(authzPermissionSchema).readonly() }).strict(),
    reader: z
      .discriminatedUnion("kind", [
        z.object({ kind: z.literal("member"), userId: z.string().min(1) }).strict(),
        z
          .object({
            kind: z.literal("apiKey"),
            apiKeyId: z.string().min(1),
            userId: z.string().min(1).nullable(),
          })
          .strict(),
      ])
      .optional(),
  })
  .strict();

/**
 * What this credential may see of its project's content. A fact rather than
 * an operation: the answer is the KEY's own cut, shared by every REST family
 * that layers LangWatchQL content gates over its own routes.
 */
export const langWatchQLCallerProtections = defineMiddlewareContext(
  "langWatchQLCallerProtections",
  langWatchQLProtectionsSchema,
);

/**
 * Who the key door resolved: a legacy project key IS its own project, an access token is its
 * person on its bound project alone, and any other key reaches the projects of its organization
 * it holds `analytics:view` on. Annotated with the framework's type, so the two cannot drift.
 */
export type LangWatchQLKeyReach = RestKeyDoorPrincipal;
export const langWatchQLKeyReachSchema: z.ZodType<LangWatchQLKeyReach> = z.discriminatedUnion(
  "kind",
  [
    z.object({ kind: z.literal("project"), projectId: z.string().min(1) }).strict(),
    z
      .object({
        kind: z.literal("apiKey"),
        apiKeyId: z.string().min(1),
        userId: z.string().min(1).nullable(),
        organizationId: z.string().min(1),
        resolvedProject: z
          .object({ id: z.string().min(1), teamId: z.string().min(1) })
          .strict()
          .optional(),
        isLangySessionKey: z.boolean().optional(),
        isStaffAccessKey: z.boolean().optional(),
        staffSpendApproved: z.boolean().optional(),
      })
      .strict(),
    z
      .object({
        kind: z.literal("cliAccessToken"),
        userId: z.string().min(1),
        organizationId: z.string().min(1),
        projectId: z.string().min(1),
        teamId: z.string().min(1),
      })
      .strict(),
  ],
);

/** The key the query door authenticated, resolved by the process rather than the handler. */
export const langWatchQLKeyReach = defineMiddlewareContext(
  "langWatchQLKeyReach",
  langWatchQLKeyReachSchema,
);

/**
 * The client a key's query came from, named by its identity headers: the CLI, an MCP server
 * (local or hosted), or anything else, which stays `rest_api` so the label stays bounded.
 */
export const LWQL_KEY_DOORS = ["rest_api", "cli", "mcp"] as const;
/** One client a key's query can come from. */
export type LangWatchQLKeyDoor = (typeof LWQL_KEY_DOORS)[number];
/** The key door's client, resolved by the process from the request rather than by the handler. */
export const langWatchQLKeyDoor = defineMiddlewareContext(
  "langWatchQLKeyDoor",
  z.enum(LWQL_KEY_DOORS),
);

export { MAX_LWQL_LENGTH };

/**
 * A bound parameter's value. Scalars only: a parameter is a *value*, and
 * anything structured would be one whose shape a declared ClickHouse type
 * cannot describe.
 */
const lwqlParameterValueSchemaDefinition = z.union([z.string(), z.number(), z.boolean(), z.null()]);
export interface LwqlParameterValueSchema extends Named<
  typeof lwqlParameterValueSchemaDefinition
> {}
export const lwqlParameterValueSchema: LwqlParameterValueSchema =
  lwqlParameterValueSchemaDefinition;

/** The characters a `{name:Type}` placeholder's name is made of, as the request body sends it. */
const LWQL_PARAMETER_NAME = /^[A-Za-z0-9_]+$/;

/** The refusal of a parameter name outside {@link LWQL_PARAMETER_NAME}. */
export const LWQL_PARAMETER_NAME_REFUSAL =
  "parameter names hold only letters, digits and underscores, as their {name:Type} placeholders do";

/**
 * The caller's parameters. A reserved name's value is not shape-checked: the refusal naming the
 * request field to send instead (`lwql_reserved_parameter_supplied`) answers, not a shape error.
 */
const lwqlParametersSchemaDefinition = z.preprocess(
  (parameters) =>
    typeof parameters === "object" && parameters !== null && !Array.isArray(parameters)
      ? Object.fromEntries(
          Object.entries(parameters).map(([name, value]) => [
            name,
            isLangWatchQLSurfaceParameter(name) ? null : value,
          ]),
        )
      : parameters,
  z
    .record(z.string(), lwqlParameterValueSchema)
    .refine(
      (parameters) => Object.keys(parameters).every((name) => LWQL_PARAMETER_NAME.test(name)),
      LWQL_PARAMETER_NAME_REFUSAL,
    ),
);

/**
 * The datapoint step a caller may request, as every door accepts it — one of
 * the {@link LWQL_ACCEPTED_GRANULARITY_STEPS}, nothing else, so an off-list
 * value is a schema rejection rather than the service's backstop.
 */
const lwqlGranularityStepSchemaDefinition = z.union(
  LWQL_ACCEPTED_GRANULARITY_STEPS.map((step) => z.literal(step)) as [
    z.ZodLiteral<(typeof LWQL_ACCEPTED_GRANULARITY_STEPS)[number]>,
    z.ZodLiteral<(typeof LWQL_ACCEPTED_GRANULARITY_STEPS)[number]>,
    ...z.ZodLiteral<(typeof LWQL_ACCEPTED_GRANULARITY_STEPS)[number]>[],
  ],
);
export interface LwqlGranularityStepSchema extends Named<
  typeof lwqlGranularityStepSchemaDefinition
> {}
export const lwqlGranularityStepSchema: LwqlGranularityStepSchema =
  lwqlGranularityStepSchemaDefinition;

const TIME_ZONE_REFUSAL = 'timeZone must be an IANA time zone name, such as "Europe/Amsterdam"';

/**
 * The zone a browser reports, sent on every run whether the statement reads it or not. One this
 * server's tzdata does not know yet runs as UTC, so a browser ahead of it still gets its rows.
 */
const lwqlReaderTimeZoneSchemaDefinition = z
  .string()
  .refine(isLangWatchQLTimeZoneName, TIME_ZONE_REFUSAL);
export interface LwqlReaderTimeZoneSchema extends Named<
  typeof lwqlReaderTimeZoneSchemaDefinition
> {}
export const lwqlReaderTimeZoneSchema: LwqlReaderTimeZoneSchema =
  lwqlReaderTimeZoneSchemaDefinition;

/** The zone a key's caller chose: a name this server does not know is refused at the door. */
const lwqlTimeZoneSchemaDefinition = z
  .string()
  .refine(isLangWatchQLTimeZone, TIME_ZONE_REFUSAL)
  .describe(
    "The IANA time zone {dashboard_context_timezone:String} is bound to, such as America/Los_Angeles; UTC when absent.",
  );
export interface LwqlTimeZoneSchema extends Named<typeof lwqlTimeZoneSchemaDefinition> {}
export const lwqlTimeZoneSchema: LwqlTimeZoneSchema = lwqlTimeZoneSchemaDefinition;

/** One submitted statement, as both doors accept it. */
const lwqlStatementSchemaDefinition = z.object({
  // Deliberately not `.trim()`: the statement the database runs must be the one
  // that was submitted, and normalising it here — however harmlessly — is the
  // first step of the rewriting this API promises never to do.
  sql: z.string().min(1).max(MAX_LWQL_LENGTH),
  parameters: lwqlParametersSchemaDefinition.optional(),
  /**
   * The period this caller is reporting over. Honoured on both doors, because
   * the same saved chart is readable from both and a statement that follows the
   * period must not have two meanings depending on which surface asked.
   */
  timeWindow: lwqlTimeWindowSchema.optional(),
  /**
   * The datapoint step for a statement that declares
   * `{period_granularity_seconds:UInt32}`, in seconds.
   */
  granularitySeconds: lwqlGranularityStepSchema.optional(),
  /** The reader's zone, for a statement that declares `{dashboard_context_timezone:String}`. */
  timeZone: lwqlReaderTimeZoneSchema.optional(),
});
export interface LwqlStatementSchema extends Named<typeof lwqlStatementSchemaDefinition> {}
export const lwqlStatementSchema: LwqlStatementSchema = lwqlStatementSchemaDefinition;

export type LangWatchQLStatementRequest = z.infer<typeof lwqlStatementSchema>;

/** A list of project ids a run names: at least one, at most the capability ceiling. */
const lwqlProjectsSchemaDefinition = z
  .array(z.string().min(1))
  .min(1, "projects must hold at least one id")
  .max(LWQL_MAX_NAMED_PROJECTS, `projects holds at most ${LWQL_MAX_NAMED_PROJECTS} ids`);
export interface LwqlProjectsSchema extends Named<typeof lwqlProjectsSchemaDefinition> {}
export const lwqlProjectsSchema: LwqlProjectsSchema = lwqlProjectsSchemaDefinition;

/** The same list for a signed-in member, at most {@link LWQL_MAX_MEMBER_PROJECTS} ids. */
const lwqlMemberProjectsSchemaDefinition = z
  .array(z.string().min(1), 'projects holds project ids; "all" is not stored in a widget')
  .min(1, "projects must hold at least one id")
  .max(LWQL_MAX_MEMBER_PROJECTS, `projects holds at most ${LWQL_MAX_MEMBER_PROJECTS} ids`);
export interface LwqlMemberProjectsSchema extends Named<
  typeof lwqlMemberProjectsSchemaDefinition
> {}
export const lwqlMemberProjectsSchema: LwqlMemberProjectsSchema =
  lwqlMemberProjectsSchemaDefinition;

/**
 * A union hides why its list branch refused ("projects holds at most 100 ids"); this gives that
 * reason back, so naming too many projects reads the same with or without "all" as a choice.
 */
function listRefusalOr(issue: {
  code?: string;
  input?: unknown;
  errors?: readonly (readonly { message: string }[])[];
}) {
  if (issue.code !== "invalid_union") return undefined;
  // Neither the word nor a list (a stray string, a number, an object): say what is accepted.
  if (!Array.isArray(issue.input)) return LWQL_PROJECTS_SEND_ALL_OR_LIST;

  return issue.errors?.[1]?.[0]?.message ?? LWQL_PROJECTS_SEND_ALL_OR_LIST;
}

/** The word that asks for every project the caller can read, sent as the string, not in a list. */
export const LWQL_ALL_PROJECTS = "all";

/** The refusal of a list holding the word; raised by the run, so it is the answer's own message. */
export const LWQL_ALL_STANDS_ALONE = '"all" stands alone; send it by itself, or list project ids';

/** The refusal of `projects` that is neither the word nor a list of ids. */
export const LWQL_PROJECTS_SEND_ALL_OR_LIST = 'projects: send "all" or a list of project ids';

/** Whether a list holds the word that asks for every project, which must be sent alone. */
export function holdsAllWord(ids: readonly string[]): boolean {
  return ids.some((id) => id.trim().toLowerCase() === LWQL_ALL_PROJECTS);
}

/** The lone word, in any case and with spaces around it. A pattern, so the OpenAPI carries it. */
const allWordSchema = z
  .string()
  .regex(/^\s*[aA][lL][lL]\s*$/)
  .transform((): typeof LWQL_ALL_PROJECTS => LWQL_ALL_PROJECTS);

/** What a run's `projects` holds for a key: the ids to read, or "all" of those it can read. */
const lwqlProjectsRequestSchemaDefinition = z.union([allWordSchema, lwqlProjectsSchemaDefinition], {
  error: listRefusalOr,
});
export interface LwqlProjectsRequestSchema extends Named<
  typeof lwqlProjectsRequestSchemaDefinition
> {}
export const lwqlProjectsRequestSchema: LwqlProjectsRequestSchema =
  lwqlProjectsRequestSchemaDefinition;

/** The same for a signed-in member, whose list holds at most {@link LWQL_MAX_MEMBER_PROJECTS}. */
const lwqlMemberProjectsRequestSchemaDefinition = z.union(
  [allWordSchema, lwqlMemberProjectsSchemaDefinition],
  { error: listRefusalOr },
);
export interface LwqlMemberProjectsRequestSchema extends Named<
  typeof lwqlMemberProjectsRequestSchemaDefinition
> {}
export const lwqlMemberProjectsRequestSchema: LwqlMemberProjectsRequestSchema =
  lwqlMemberProjectsRequestSchemaDefinition;

/**
 * `POST /api/v1/query`'s body: a statement, optionally narrowed to one project the key reads.
 * The workbench runs inside one project already, so only the key door accepts `projectId`.
 */
const lwqlKeyStatementSchemaDefinition = z.object({
  ...lwqlStatementSchema.shape,
  timeZone: lwqlTimeZoneSchema.optional(),
  projectId: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Reads this one project, which the key must hold analytics:view on. Send projectId or projects, not both.",
    ),
  projects: lwqlProjectsRequestSchema
    .optional()
    .describe(
      'The projects to read, each one the key holds analytics:view on, or the string "all" for every project the key can read. A key that reaches several projects must name them or send "all"; a key that reads one project defaults to it. When the statement declares {dashboard_context_projects:Array(String)}, params.dashboard_context_projects lists what was read.',
    ),
  sources: traceSourcesSchema
    .optional()
    .describe(
      "The trace origins {dashboard_context_sources:Array(String)} is bound to; application when absent. The placeholder does not filter by itself: the statement keeps its rows with a predicate such as WHERE Source IN {dashboard_context_sources:Array(String)}. A statement that never uses the placeholder counts every origin.",
    ),
});
export interface LwqlKeyStatementSchema extends Named<typeof lwqlKeyStatementSchemaDefinition> {}
export const lwqlKeyStatementSchema: LwqlKeyStatementSchema = lwqlKeyStatementSchemaDefinition;

export type LangWatchQLKeyStatementRequest = z.infer<typeof lwqlKeyStatementSchema>;

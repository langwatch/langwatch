/**
 * `defineRestRouter`: one complete declaration per route — its sources, its
 * answers, the door it is asked behind and the handler that answers it — with
 * declaration-time asserts that refuse an incoherent route where it is written.
 */
import type {
  Actor,
  Authorization,
  AuthzDeclaredScopeId,
  AuthzPermission,
  CliTokenActor,
  PlatformTierPermission,
  ScopeTierField,
  ProofBearingPermission,
} from "@langwatch/authorization";
import type { ModuleApiToken, ModuleName } from "@langwatch/module";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type * as httpStatusModule from "hono/utils/http-status";
import { z } from "zod";

import {
  assertNotPlatformPermission,
  permissionsTogether,
  platformPermissionOf,
  SCOPE_INPUT_FIELDS,
  type ApiEntitlement,
  type PlatformPermissionDeclaration,
  type PlatformPermissionTarget,
  type Credential,
  type EntitlementGate,
  type EntitlementOptions,
  type RouteAccess,
  type SendsToUrlMark,
} from "../access/access.ts";
import {
  assertInputPermission,
  isInputPermission,
  permissionsOfChoice,
  type ExactInputPermission,
  type InputPermission,
} from "../access/input-permission.ts";
import { PayloadTooLargeError } from "../errors.ts";
import type { ApiHandlerArguments } from "../handler-arguments.ts";
import {
  assertAddressingOptions,
  assertVersionLabel,
  DEFAULT_GENERATION,
  type DateVersion,
  type HttpMethod,
  type RestAddressing,
  type RestAddressingOptions,
} from "./addressing.ts";
import {
  assertCardWords,
  assertConfirmationMark,
  type RestConfirmation,
  type RestSpendingConfirmation,
} from "./confirmation.ts";
import type { RestIdempotency } from "./idempotency.ts";
import {
  isKeyDoor,
  keyKindsOf,
  type RestKeyCredential,
  type RestKeyDoor,
  type RestKeyKindDoor,
  type RestKeyKinds,
} from "./key-credential.ts";
import type { RestTransportDocs } from "./openapi.ts";
import {
  defineMiddlewareContext,
  type MiddlewareContext,
  type RawBodyValue,
  type RestCachePolicy,
  type RestMultipart,
  type RestMultipartDeclared,
  type RestMultipartFiles,
  type RestInputMediaType,
  type RestMediaTypeMismatch,
  type RestRateLimitPolicy,
  type RestRawAnswerDeclared,
  type RestRawBody,
  type RestRawBodyDeclared,
  type RestRawBodyForm,
  type RestRawResponse,
  type RestRawResult,
} from "./request.ts";
import {
  defaultProducesFor,
  kindNeedsReason,
  type RestProducedFor,
  type RestProducerFor,
  type RestProtocolRefusal,
  type RestResponseDeclaration,
  type RestResponseDeclared,
  type RestResponseKind,
} from "./response-kind.ts";

// ─────────────────────────────────────────────────────────────────────────────
// `defineRestRouter`: one complete declaration per route, under a namespace and
// a version. REST shares no declaration with a browser client the way tRPC
// does, so each route states its whole identity here.
// ─────────────────────────────────────────────────────────────────────────────

/** The portable part of a feature API token; no kernel dependency. */
export type FeatureApiWitness<Api> = ModuleApiToken<Api>;

type ObjectSource = z.ZodObject | z.ZodDiscriminatedUnion<readonly z.ZodObject[]>;
/** An object, a union of objects, or two of those intersected: every one parses to an object. */
type SourceSchema = ObjectSource | z.ZodIntersection<ObjectSource, ObjectSource>;
type Missing = undefined;
type RouteSource = SourceSchema | RestRawBodyDeclared | RestMultipartDeclared | Missing;
/** `:id{.+?}` declares a Hono regex constraint; the parameter's name is the part before it. */
type StripParamConstraint<Segment extends string> = Segment extends `${infer Bare}{${string}}`
  ? Bare
  : Segment;
type PathParameterNames<Path extends string> = Path extends `${string}:${infer Tail}`
  ? Tail extends `${infer Name}/${infer Rest}`
    ? StripParamConstraint<Name> | PathParameterNames<`/${Rest}`>
    : StripParamConstraint<Tail>
  : never;
type ExactPathSchema<Path extends string, Schema extends z.ZodObject> =
  Exclude<keyof Schema["shape"], PathParameterNames<Path>> extends never
    ? Exclude<PathParameterNames<Path>, keyof Schema["shape"]> extends never
      ? Schema
      : never
    : never;
type UnionKeys<Value> = Value extends unknown ? keyof Value : never;
type DistinctSchema<
  Schema extends SourceSchema,
  Other extends RouteSource,
> = Other extends SourceSchema
  ? Extract<UnionKeys<z.output<Schema>>, UnionKeys<z.output<Other>>> extends never
    ? Schema
    : never
  : Schema;
/** An array body as the handler is handed it: the array, under the name the route gave it. */
type RestArrayBody<Field extends string, Item extends z.ZodType> = z.ZodObject<{
  [Key in Field]: z.ZodArray<Item>;
}>;
type SourceInput<Schema extends RouteSource> = Schema extends SourceSchema
  ? z.output<Schema>
  : unknown;
/**
 * A raw body is read, never parsed, so it contributes nothing to the input; a
 * multipart body contributes the fields it declared, and its files arrive
 * beside the input rather than inside it.
 */
type ParsedBody<Body extends RouteSource> = Body extends RestRawBodyDeclared
  ? Missing
  : Body extends RestMultipartDeclared<infer Fields, RestMultipartFiles>
    ? Fields
    : Body;
type RouteInput<Params extends RouteSource, Query extends RouteSource, Body extends RouteSource> = [
  Params,
  Query,
  ParsedBody<Body>,
] extends [Missing, Missing, Missing]
  ? undefined
  : SourceInput<Params> & SourceInput<Query> & SourceInput<ParsedBody<Body>>;
/**
 * The body a route answers with, as a schema. A discriminated union is one
 * answer with several shapes - a create that either found the object or started
 * an upload - and publishes as `oneOf` with its discriminator.
 */
type OutputSchema =
  | z.ZodObject
  | z.ZodArray
  | z.ZodVoid
  | z.ZodUndefined
  | z.ZodDiscriminatedUnion<readonly z.ZodObject[]>;

/**
 * What a project-scoped door knows about the caller beyond the request's own input: the
 * platform-URL slug, the person a personal view is filtered for, and the actor an action is
 * recorded against. Each module whose routes name it provides it with `projectRequestContextOf`.
 */
export const projectRequestContext = defineMiddlewareContext(
  "projectRequestContext",
  z.object({
    projectSlug: z.string(),
    viewerUserId: z.string().nullable(),
    actorId: z.string(),
  }),
);

/**
 * The browser session the browser door resolved, as `{ id }`, or null for a caller with none.
 * Each module whose routes name it provides it with `browserSessionOfRequest`.
 */
export const browserSessionContext = defineMiddlewareContext(
  "browserSession",
  z.object({ id: z.string().min(1) }).nullable(),
);

/**
 * The caller's address as the door resolved it (ClientAddress), or null where none was. Each module
 * whose routes name it provides it with `callerAddressOfRequest`; no route reads a proxy header.
 */
export const callerAddressContext = defineMiddlewareContext("callerAddress", z.string().nullable());

/**
 * The caller's two-character country, as a trusted Cloudflare edge named it, or null. Provided
 * with `callerCountryOfRequest`; it carries the same trust as `callerAddressContext`.
 */
export const callerCountryContext = defineMiddlewareContext("callerCountry", z.string().nullable());

/** When a route points a delivery at a URL the caller names, read from its parsed input. */
export type RestSendsToUrl = SendsToUrlMark;

/** The tenant a deployment-secret caller's verified body names, or null when it names none. */
export type RestSignedTenant = (signedBody: string) => AuthzDeclaredScopeId | null;

/**
 * The people behind the key that same body names; asked only where one of them could be held.
 * A method, as the stored handler is, so the app it reads through stays bivariant.
 */
export type RestSignedKeyPeople<Api> = {
  read(input: Readonly<{ app: Api; signedBody: string }>): Promise<readonly string[]>;
}["read"];

/** What a superseded family or route answers with, and what replaces it. */
export type RestDeprecation = Readonly<{
  /** The path of the family or route that replaces this one. */
  readonly successor: string;
  readonly notice?: string;
}>;

/** A path in another module's namespace: retired by its `deprecate` plan, or `permanent` (§8). */
export type RestSharedPath = Readonly<
  {
    /** The module whose namespace the path sits in. */
    readonly owner: ModuleName;
    readonly reason: string;
  } & (
    | {
        /** The plan or release that retires the shared path. */
        readonly deprecate: string;
        readonly permanent?: never;
      }
    | {
        /** Ruled to stay: a nested sub-resource the owner's namespace carries for good. */
        readonly permanent: true;
        readonly deprecate?: never;
      }
  )
>;

/**
 * The credentials a declaration may choose a door for. `public` is absent on
 * purpose: nothing is resolved for it, so naming it would type a handler's
 * scope as a value no door establishes — use `publicRoute` access instead.
 */
export type RestDoorCredential = Extract<
  Credential,
  | "project"
  | "organization"
  | "api_key"
  | "scim_token"
  | "internal_secret"
  | "instance_admin"
  | "session_key"
  | "cli_token"
  | "otlp_ingest"
  | "licence_token"
  | "staff_access"
  | "browser"
>;

/**
 * Which scope tier each door's credential resolves — the one table both the
 * handler's type and the runtime's assert read, so a door can't promise one
 * tier and hand over another. `null` means no tenant (a deployment's own secret).
 */
export const DOOR_SCOPE_TIER = {
  project: "project",
  organization: "organization",
  api_key: "organization",
  scim_token: "organization",
  browser: null,
  internal_secret: null,
  instance_admin: null,
  session_key: "project",
  cli_token: "organization",
  otlp_ingest: "project",
  licence_token: "organization",
  // ADR-202: an approved staff agent's ops token. It reads across organizations, so it resolves
  // no tenant; its routes ask only platform-tier permissions, which the door answers.
  staff_access: null,
} as const satisfies Record<RestDoorCredential, AuthzDeclaredScopeId["tier"] | null>;

/** The scope a handler on `Door` is handed: the tier that door resolves. */
type DoorScope<Door extends RestDoorCredential> = (typeof DOOR_SCOPE_TIER)[Door] extends null
  ? null
  : Extract<AuthzDeclaredScopeId, { tier: (typeof DOOR_SCOPE_TIER)[Door] }>;
/** The schema a route declared for the session its door hands beside the actor, if any. */
type RouteSession = z.ZodType | Missing;
type SessionArguments<Session extends RouteSession> = Session extends z.ZodType
  ? { readonly session: z.output<Session> }
  : unknown;
/** The key the door resolved (E5), handed only to a route that declared it reads it. */
type KeyArguments<Key extends boolean> = Key extends true
  ? { readonly key: RestKeyCredential }
  : unknown;
/** A route that declared a proof-bearing permission is handed the door's proof, never null. */
type ProofArguments<Proof extends boolean> = Proof extends true
  ? { readonly authorization: Authorization }
  : unknown;
/** A route asking at several targets is handed each proof-bearing target's proof, by its field. */
type TargetProofArguments<Composed extends boolean, Fields extends string> = Composed extends true
  ? [Fields] extends [never]
    ? unknown
    : { readonly authorizations: Readonly<Record<Fields, Authorization>> }
  : unknown;
/**
 * What a route's own door may be told: the session it hands, whether the handler reads the key
 * (key doors only, E5), and the key kinds it admits (the project door only, E7).
 */
type RouteCredentialOptions<
  Door extends RestDoorCredential,
  Session extends RouteSession,
> = Readonly<
  { session?: Session } & ([Door] extends [RestKeyDoor] ? unknown : { key?: never }) &
    ([Door] extends [RestKeyKindDoor] ? { keyKinds?: RestKeyKinds } : { keyKinds?: never })
>;
export type AskFieldPermission = (field: string) => Promise<void>;
type ScopedHandlerArguments<
  Input,
  App,
  Door extends RestDoorCredential,
  Session extends RouteSession,
> = SessionArguments<Session> &
  Omit<ApiHandlerArguments<Input, App>, "scope" | "actor"> & {
    readonly actor: Door extends "browser"
      ? Extract<Actor, { type: "user" }>
      : Door extends "cli_token"
        ? CliTokenActor
        : Actor | null;
    readonly scope: DoorScope<Door>;
    /**
     * The scope this route's own path named, when its permission was checked
     * there; `null` on every route checked at the credential's own scope.
     */
    readonly target: AuthzDeclaredScopeId | null;
    /**
     * Asks a field's permission through the door, for a route that declared it with
     * `askedBy: "handler"`; throws the door's own refusal, and on a field not declared that way.
     */
    readonly askFieldPermission: AskFieldPermission;
  };
/** A public route resolves no credential, so it knows neither actor nor scope. */
type PublicHandlerArguments<Input, App> = Omit<
  ApiHandlerArguments<Input, App>,
  "actor" | "scope"
> & {
  readonly actor: null;
  readonly scope: null;
  readonly target: null;
  /**
   * Names the key the handler resolved on the request's access record, by id and kind only: a
   * public route that authenticates in its handler has no door to record it.
   */
  readonly recordKey: (key: RestKeyCredential) => void;
};
/**
 * A route the door answers with or without a credential: both halves of the
 * caller are nullable together, so a handler cannot read one and assume the
 * other.
 */
type OptionalHandlerArguments<Input, App, Door extends RestDoorCredential> = Omit<
  ApiHandlerArguments<Input, App>,
  "actor" | "scope"
> & {
  readonly actor: Actor | null;
  readonly scope: DoorScope<Door> | null;
  readonly target: null;
};
type DeferredHandlerArguments<Input, App> = Omit<
  ApiHandlerArguments<Input, App>,
  "actor" | "scope"
> & {
  readonly actor: Actor | null;
  readonly scope: null;
  readonly target: null;
};
type HandlerArgumentsFor<
  Access extends RouteAccessKind,
  Input,
  App,
  Door extends RestDoorCredential,
  Session extends RouteSession,
> = Access extends "public"
  ? PublicHandlerArguments<Input, App>
  : Access extends "optional"
    ? OptionalHandlerArguments<Input, App, Door>
    : Access extends "deferred"
      ? DeferredHandlerArguments<Input, App>
      : ScopedHandlerArguments<Input, App, Door, Session>;
export type RouteAccessKind = "scoped" | "public" | "authenticated" | "optional" | "deferred";
/**
 * What a stored handler is invoked with, once the declaration's own types are
 * gone: every door's arguments widened to one shape. Real types are enforced
 * by `handle`; this is a method only so the parameter stays bivariant.
 */
export type StoredHandlerArguments<Api> = Readonly<{
  app: Api;
  input: unknown;
  actor: Actor | null;
  scope: AuthzDeclaredScopeId | null;
  target: AuthzDeclaredScopeId | null;
  authorization: Authorization | null;
  /** Each proof-bearing target's proof, by its field; present only on a route asking several. */
  authorizations?: Readonly<Record<string, Authorization>>;
  /** The door's session parsed against the route's schema; undefined when it declared none. */
  session: unknown;
  /** The key the door resolved, for a route that declared it reads it; undefined elsewhere. */
  key: RestKeyCredential | undefined;
  signal: AbortSignal | undefined;
  /** Read once, only for a route that declared it; undefined everywhere else. */
  raw: string | Uint8Array | ReadableStream<Uint8Array> | null | undefined;
  /** The file parts a multipart route named; undefined everywhere else. */
  files: Readonly<Record<string, File>> | undefined;
  /** The producer for the kind a route declared; undefined everywhere else. */
  response: RestProducerFor<RestResponseKind> | undefined;
  request: Request;
  /** Asks a permission the route left to its handler; undefined where no caller is known. */
  askFieldPermission?: AskFieldPermission | undefined;
  /** A public route's handler names the key it resolved; undefined on every other route. */
  recordKey?: ((key: RestKeyCredential) => void) | undefined;
}>;
type StoredHandler<Api> = {
  invoke(args: StoredHandlerArguments<Api>, ...context: unknown[]): unknown;
}["invoke"];
/**
 * A handler with its declaration's own types erased. The door, the raw form and
 * the parsed input each shape the arguments differently, so no one written
 * signature is comparable to all of them; `handle` is where they are enforced.
 */
type ErasedHandler = (args: never, ...context: never[]) => unknown;

/** A body cap read from the module's app on each request, erased like the handler. */
export type RestBodyLimitResolver = (app: never) => number;

/** A route's body cap: fixed bytes, or the module app's deployment setting. */
export type RestBodyLimit = Readonly<{
  maxBytes: number | RestBodyLimitResolver;
  onExceeded(): Error;
}>;
type MiddlewareContextValues<Middleware extends readonly MiddlewareContext[]> = {
  [Index in keyof Middleware]: z.output<Middleware[Index]["schema"]>;
};
/** The context a route asks its module for; `withHeaders` values bind themselves. */
type ProvidedContexts<Middleware extends readonly MiddlewareContext[]> = Exclude<
  Middleware[number],
  { readonly source: "headers" }
>;

/** The methods a route may name, spelled the way HTTP spells them. */
export type RestMethodName = Uppercase<HttpMethod>;

/** The statuses a route declares answers for, each with the body it carries. */
export type RestRouteAnswers = Readonly<Record<number, OutputSchema>>;
export type RestDeclaredResult<Answers extends RestRouteAnswers> = {
  [Status in keyof Answers]: Readonly<{
    status: Status & httpStatusModule.StatusCode;
    headers?: Readonly<Record<string, string>>;
    body: z.input<Answers[Status] & OutputSchema>;
  }>;
}[keyof Answers];
type MaterialOutputKeys<Value> = {
  [Key in keyof Value]-?: Exclude<Value[Key], undefined> extends never ? never : Key;
}[keyof Value];
type OutputWithDeclaredKeys<Actual, Declared> =
  Exclude<MaterialOutputKeys<Actual>, keyof Declared> extends never ? Actual : never;
type ExactOutputMember<Actual, Declared> = Declared extends unknown
  ? Actual extends Declared
    ? Actual extends readonly unknown[]
      ? Actual
      : OutputWithDeclaredKeys<Actual, Declared>
    : never
  : never;
type ExactDeclaredOutput<Actual, Declared> = Actual extends unknown
  ? ExactOutputMember<Actual, Declared>
  : never;
type OutputResultCheck<Output extends RouteAnswer, Result> = Output extends OutputSchema
  ? [Awaited<Result>] extends [ExactDeclaredOutput<Awaited<Result>, z.infer<Output>>]
    ? unknown
    : never
  : unknown;
/**
 * What the handler returns: its own bytes, the one declared body, one
 * `{ status, body }` of the several a route declared, or nothing. The answer
 * slot holds exactly one of those, so a route states its answers in one place.
 */
type RouteResult<Output extends RouteAnswer> =
  Output extends RestResponseDeclared<infer Kind>
    ? RestProducedFor<Kind> | Promise<RestProducedFor<Kind>>
    : SerialisedRouteResult<Output>;
/** The answers the framework itself writes: its own bytes, one schema's, or several. */
type SerialisedRouteResult<Output extends RouteAnswer> = Output extends RestRawAnswerDeclared
  ? RestRawResult | Promise<RestRawResult>
  : Output extends OutputSchema
    ? z.infer<Output> | Promise<z.infer<Output>>
    : Output extends RestRouteAnswers
      ? RestDeclaredResult<Output> | Promise<RestDeclaredResult<Output>>
      : void | Promise<void>;
type RouteAnswer =
  | OutputSchema
  | RestRouteAnswers
  | RestRawAnswerDeclared
  | RestResponseDeclared
  | Missing;

/**
 * What a declared kind needs said about it: the media types a bytes or
 * protocol answer publishes, and the reason the two kinds that write a wire we
 * do not own are written at all.
 */
export type RestResponseOptions<
  Kind extends RestResponseKind,
  Produces extends string | readonly string[],
> = Readonly<{ produces?: Produces; because?: string }> &
  (Kind extends "bytes" | "protocol" ? Readonly<{ produces: Produces }> : unknown) &
  (Kind extends "protocol" | "forwarded" ? Readonly<{ because: string }> : unknown) &
  (Kind extends "protocol" ? Readonly<{ refusal?: RestProtocolRefusal }> : unknown);

/** Those same options once the kind is gone: what the declaration reads off them. */
type DeclaredResponseOptions = Readonly<{
  produces?: string | readonly string[];
  because?: string;
  refusal?: RestProtocolRefusal;
}>;

function declaredProduces(options: DeclaredResponseOptions): readonly string[] | undefined {
  if (options.produces === undefined) return undefined;

  return typeof options.produces === "string" ? [options.produces] : options.produces;
}

function declaredReason(options: DeclaredResponseOptions): string | undefined {
  return options.because;
}

function declaredRefusal(options: DeclaredResponseOptions): RestProtocolRefusal | undefined {
  return options.refusal;
}

/**
 * The producer a declared kind hands the handler, beside its input, and the
 * request the two forwarding kinds read for themselves. A route with no
 * declared kind is handed no producer, so it has no way to write bytes.
 */
type ResponseArguments<Answer extends RouteAnswer> =
  Answer extends RestResponseDeclared<infer Kind, infer Produces>
    ? Readonly<{ response: RestProducerFor<Kind, Produces> }> &
        (Kind extends "protocol" | "forwarded" ? Readonly<{ request: Request }> : unknown)
    : unknown;

/** The bytes a route that declared a raw body is handed, beside its input. */
type RawBodyArguments<Body extends RouteSource> =
  Body extends RestRawBodyDeclared<infer Form> ? Readonly<{ raw: RawBodyValue<Form> }> : unknown;

/**
 * The files a multipart route is handed, beside its input: each part it named,
 * present for certain when the declaration said the request must carry it.
 */
type MultipartArguments<Body extends RouteSource> =
  Body extends RestMultipartDeclared<z.ZodObject, infer Files>
    ? Readonly<{
        files: {
          readonly [Name in keyof Files]: Files[Name]["required"] extends true
            ? File
            : File | undefined;
        };
      }>
    : unknown;

/**
 * The request a route that writes its own bytes reads for itself: the method an
 * any-method route dispatches on, and the whole `Request` an alias forwards.
 */
type RawResponseArguments<Output extends RouteAnswer> = Output extends RestRawAnswerDeclared
  ? Readonly<{ request: Request }>
  : unknown;

/**
 * Where a route's permission is checked: `route` asks at the scope the route's
 * own path names, not the one the credential resolved. `param` is the field that
 * tier is spelled with; `field` is the input field carrying it, when not `param`.
 */
export type RestPermissionTarget =
  | Readonly<{ at: "route"; param: ScopeTierField; field?: string }>
  | Readonly<{ at: "header"; param: ScopeTierField; header: string }>
  | Readonly<{ at: "body"; param: ScopeTierField; schema: z.ZodObject; field?: string }>;

/** A platform-tier permission asked of the operator's PLATFORM grant (E4). */
export type RestPermissionPlatform = PlatformPermissionTarget;

/**
 * How far a key that names no project is asked the route's permission. `grants` passes when it
 * holds the permission at any scope it is granted at, for a resource that names its own scopes;
 * `organization` asks at the whole organization, whatever project the key named.
 */
export type RestPermissionReach = Readonly<{ at: "grants" | "organization" }>;

/** A permission asked at a further route target, after the route's first (ADR-201 §2). */
export type RestFurtherPermission = Readonly<{
  permission: AuthzPermission;
  target: Extract<RestPermissionTarget, { at: "route" }>;
}>;

/** A permission asked, beside the route's own and at its scope, when the input carries `field`. */
export type RestPermissionWhenPresent = Readonly<{
  field: string;
  permission: AuthzPermission;
  /** Who asks: the door before the handler, or the handler once it is about to use the field. */
  askedBy: "door" | "handler";
}>;

/** The input field a route target is named by: its `field`, else its `param`. */
export function routeTargetField(target: Readonly<{ param: string; field?: string }>): string {
  return target.field ?? target.param;
}

/**
 * The operator flags that open the permission to a legacy project key whose project they list,
 * on top of ingestion and full access: one flag, or several where any of them opens it.
 */
export type RestLegacyKeyScopes = string | readonly [string, ...string[]];

/**
 * Where the permission is asked, and the legacy key scopes that open it. The scopes ride on the
 * permission they open, so a route that asks none has nowhere to name them.
 */
export type RestPermissionOptions<
  Where extends RestPermissionTarget | RestPermissionReach =
    | RestPermissionTarget
    | RestPermissionReach,
> =
  | (Where & Readonly<{ legacyKey?: RestLegacyKeyScopes }>)
  | Readonly<{ at?: never; legacyKey: RestLegacyKeyScopes }>;

export type RestTransportRoute<Api> = Readonly<{
  readonly method: HttpMethod;
  readonly path: string;
  readonly operation: string;
  readonly version: DateVersion;
  readonly docs?: RestTransportDocs;
  readonly params?: z.ZodObject;
  readonly input?: SourceSchema;
  /** Present exactly when the body is a JSON array: `input` is then `{ [as]: schema }`. */
  readonly arrayBody?: RestArrayBodyDeclared;
  /** The one permission, or the first of several; absent with an access kind or `permissionBy`. */
  readonly permission?: AuthzPermission;
  /** Present exactly when the route asks several permissions together, in this order. */
  readonly permissions?: readonly [AuthzPermission, AuthzPermission, ...AuthzPermission[]];
  /** Present exactly when the permission is chosen from the parsed input. */
  readonly permissionBy?: InputPermission;
  /** Where that permission is asked; absent means at the credential's scope. */
  readonly permissionTarget?: RestPermissionTarget;
  /** Present exactly when the route asks at several targets: each after the first, in order. */
  readonly furtherPermissions?: readonly RestFurtherPermission[];
  /** Present exactly when a permission is asked only for an input carrying a field. */
  readonly permissionsWhenPresent?: readonly RestPermissionWhenPresent[];
  /** How far the key door asks it; absent means the key's project, else its organization. */
  readonly permissionReach?: RestPermissionReach["at"];
  /** Present exactly when `permission` is asked at the platform, with how it refuses (E4). */
  readonly permissionPlatform?: PlatformPermissionDeclaration;
  /** Present exactly when the handler is handed the key its door resolved (E5). */
  readonly key?: true;
  /** Present exactly when the route admits only these key kinds (E7). */
  readonly keyKinds?: RestKeyKinds;
  /** Present exactly when the route named an access kind instead. */
  readonly access?: RouteAccess;
  readonly permissionScope?: string;
  readonly query?: z.ZodObject;
  readonly output: OutputSchema;
  /** Present exactly when the route declared several answers with `responds`. */
  readonly answers?: RestRouteAnswers;
  /** Present exactly when the route reads its own body instead of parsing one. */
  readonly rawBody?: RestRawBody;
  /** Present exactly when the JSON body named its media type. */
  readonly inputMediaType?: RestInputMediaType;
  /** Present exactly when the route's request carries files beside its fields. */
  readonly multipart?: RestMultipart;
  /** Present exactly when the route counts how often one caller may ask. */
  readonly rateLimit?: RestRateLimitPolicy;
  /** Present exactly when the route's answer stands for a while. */
  readonly cache?: RestCachePolicy;
  /** Present exactly when the route asks the tenant to hold an entitlement. */
  readonly entitlement?: EntitlementGate;
  /** Present exactly when the route mints a credential. */
  readonly mintsCredential?: true;
  /** Present exactly when the route reaches the per-project workflow runner (ADR-223). */
  readonly runsCode?: true;
  /** Present exactly when the route is refused on an aggregate though its permission is exempt. */
  readonly refusedOnAggregate?: true;
  /** Present exactly when the route starts a run that spends the organization's money. */
  readonly spends?: true;
  /** Present exactly when a run route says why it spends nothing. */
  readonly spendExempt?: string;
  /** Present exactly when the route answers what an organization's users or runs wrote. */
  readonly servesContent?: true;
  /** Present exactly when the route can point a delivery at a URL the caller names. */
  readonly sendsToUrl?: RestSendsToUrl;
  /** Present exactly when a deployment-secret route reads its tenant from the signed body. */
  readonly signedTenant?: RestSignedTenant;
  /** Present exactly when a signed tenant's route also reads the people behind the key it names. */
  readonly signedKeyPeople?: RestSignedKeyPeople<Api>;
  /** Present exactly when operator flags open the route to a legacy project key. */
  readonly legacyKeyScopes?: readonly [string, ...string[]];
  /** Present exactly when the route's create is replayable under a caller key. */
  readonly idempotency?: RestIdempotency;
  /** Present exactly when the route writes its own body instead of a schema's. */
  readonly rawResponse?: RestRawResponse;
  /** Present exactly when the route declared the kind of answer it gives. */
  readonly response?: RestResponseDeclaration;
  /** Present exactly when a `responds()` route writes its refusals in its own wire. */
  readonly refusal?: RestProtocolRefusal;
  /** Every method this one declaration answers; the declared method alone by default. */
  readonly methods?: readonly HttpMethod[];
  /** True for the one route of a path that answers whatever method arrives. */
  readonly anyMethod?: boolean;
  readonly status?: ContentfulStatusCode;
  readonly middleware?: readonly MiddlewareContext[];
  readonly bodyLimit?: RestBodyLimit;
  readonly deprecated?: RestDeprecation;
  /** Present when the path sits in another module's namespace (R10). */
  readonly sharedPath?: RestSharedPath;
  /** The door this ONE route answers behind; the family's own when absent. */
  readonly credential?: RestDoorCredential;
  /** The schema the door's session is parsed against; present exactly when one was declared. */
  readonly session?: z.ZodType;
  /** Present exactly when the route declared the trail it leaves. */
  readonly audit?: string;
  /** Present exactly when the route declared it leaves no trail, and why. */
  readonly auditExempt?: string;
  /** Present exactly when a Langy key needs the person's click before the route runs. */
  readonly confirmation?: RestConfirmation<Api>;
  /** Present exactly when a Langy key needs the person's click before the route starts spending. */
  readonly spendingConfirmation?: RestSpendingConfirmation<Api>;
  /** Present exactly when a route that removes something says why it asks for no click. */
  readonly confirmationExempt?: string;
  /** Present exactly when a write route declared it never removes or disables a record. */
  readonly keepsRecords?: true;
  readonly handler: StoredHandler<Api>;
}>;

/** Inert REST transport metadata consumed by a process-owned mount adapter. */
export type RestTransportDeclaration<
  Api,
  Named extends RestDoorCredential = RestDoorCredential,
  Needs extends MiddlewareContext = MiddlewareContext,
> = Readonly<{
  readonly protocol: "rest";
  readonly api: FeatureApiWitness<Api>;
  /** The family's own path segment: `/api/<namespace>`. */
  readonly namespace: string;
  readonly version: DateVersion;
  readonly addressing: RestAddressing;
  /** Whether the family's `dated` addresses also answer under `/api/v1`. */
  readonly v1Twin: boolean;
  /** Every answer at the bare `/api/<namespace>` path names the `/api/v1` twin as successor. */
  readonly bareDeprecated?: true;
  /** The generation a `v1-in-path` family names in its own path. */
  readonly generation: string;
  /**
   * The door these routes are answered behind, and so the scope every handler
   * is handed. Declared, not mounted: the handler's own type follows it.
   */
  readonly credential: RestDoorCredential;
  /** Type-only, never set: the doors its non-public routes name, which `.withDoors` keys match. */
  readonly named?: Named;
  /** Type-only, never set: the context its routes ask for, keyed by `.provideMiddlewareContext`. */
  readonly needs?: Needs;
  /** Applies to every route the family declares, unless a route names its own. */
  readonly deprecated?: RestDeprecation;
  readonly routes: readonly RestTransportRoute<Api>[];
}>;

/** The array a body is validated as, and the input field it is handed under. */
export type RestArrayBodyDeclared = Readonly<{ as: string; schema: z.ZodArray }>;

/** Everything a route has declared so far, before `handle` freezes it. */
type RouteState = Readonly<{
  params?: z.ZodObject;
  input?: SourceSchema;
  arrayBody?: RestArrayBodyDeclared;
  query?: z.ZodObject;
  output?: OutputSchema;
  answers?: RestRouteAnswers;
  rawBody?: RestRawBody;
  inputMediaType?: RestInputMediaType;
  multipart?: RestMultipart;
  rateLimit?: RestRateLimitPolicy;
  cache?: RestCachePolicy;
  entitlement?: EntitlementGate;
  mintsCredential?: true;
  runsCode?: true;
  refusedOnAggregate?: true;
  spends?: true;
  spendExempt?: string;
  servesContent?: true;
  sendsToUrl?: RestSendsToUrl;
  signedTenant?: RestSignedTenant;
  signedKeyPeople?: RestSignedKeyPeople<never>;
  legacyKeyScopes?: readonly [string, ...string[]];
  idempotency?: RestIdempotency;
  rawResponse?: RestRawResponse;
  /** Present exactly when the route declared the kind of answer it gives. */
  response?: RestResponseDeclaration;
  refusal?: RestProtocolRefusal;
  methods?: readonly HttpMethod[];
  anyMethod?: boolean;
  permission?: AuthzPermission;
  permissions?: readonly [AuthzPermission, AuthzPermission, ...AuthzPermission[]];
  permissionBy?: InputPermission;
  permissionTarget?: RestPermissionTarget;
  furtherPermissions?: readonly RestFurtherPermission[];
  permissionsWhenPresent?: readonly RestPermissionWhenPresent[];
  permissionReach?: RestPermissionReach["at"];
  permissionPlatform?: PlatformPermissionDeclaration;
  key?: true;
  keyKinds?: RestKeyKinds;
  access?: RouteAccess;
  version?: DateVersion;
  docs?: RestTransportDocs;
  status?: ContentfulStatusCode;
  middleware?: readonly MiddlewareContext[];
  bodyLimit?: RestBodyLimit;
  deprecated?: RestDeprecation;
  sharedPath?: RestSharedPath;
  credential?: RestDoorCredential;
  session?: z.ZodType;
  audit?: string;
  auditExempt?: string;
  confirmation?: RestConfirmation<never>;
  spendingConfirmation?: RestSpendingConfirmation<never>;
  confirmationExempt?: string;
  keepsRecords?: true;
}>;

type RouteReady<
  Path extends string,
  Params extends RouteSource,
  Permission extends boolean,
> = Permission extends true
  ? PathParameterNames<Path> extends never
    ? true
    : Params extends SourceSchema
      ? true
      : false
  : false;
type HasJsonDeclarations<
  Body extends RouteSource,
  Output extends RouteAnswer,
> = Body extends SourceSchema
  ? Output extends OutputSchema | RestRouteAnswers
    ? true
    : false
  : false;
type JsonRouteExempt<
  Access extends RouteAccessKind,
  Output extends RouteAnswer,
> = Access extends "public"
  ? true
  : Output extends RestRawAnswerDeclared
    ? true
    : Output extends RestResponseDeclared
      ? true
      : false;
type JsonDeclarationsReady<
  Strict extends boolean,
  Body extends RouteSource,
  Output extends RouteAnswer,
  Access extends RouteAccessKind,
> = Strict extends true
  ? JsonRouteExempt<Access, Output> extends true
    ? true
    : HasJsonDeclarations<Body, Output>
  : true;

/**
 * Everything a half-declared route knows about itself, as one record. The
 * builder carries it as a single type parameter, so an option is a field here
 * and one return type on the method that sets it, not a line on all of them.
 */
type RouteShape = Readonly<{
  method: HttpMethod;
  path: string;
  params: RouteSource;
  body: RouteSource;
  query: RouteSource;
  /** What the route answers with: a schema, several, its own bytes, or nothing. */
  answer: RouteAnswer;
  /** Whether the route has said how it is reached - a permission or an access kind. */
  permission: boolean;
  /** Whether that permission mints the proof the handler is handed (ADR-166). */
  proof: boolean;
  /** Whether a further permission is asked at a route target of its own (ADR-201 §2). */
  composed: boolean;
  /** The fields of the route targets whose permission mints a proof. */
  proofTargets: string;
  middleware: readonly MiddlewareContext[];
  access: RouteAccessKind;
  /** The family's door, which a route may narrow to its own. */
  family: RestDoorCredential;
  door: RestDoorCredential;
  /** The doors the family's routes handled so far answer behind. */
  named: RestDoorCredential;
  /** The context the family's routes handled so far ask their module for. */
  needs: MiddlewareContext;
  /** The family's session schema, and the one this route's own door declared. */
  familySession: RouteSession;
  session: RouteSession;
  /** Whether the handler is handed the key its door resolved. */
  key: boolean;
  strict: boolean;
}>;

/** `S` with the fields `Changes` names replaced: one declaration, one move. */
type With<S extends RouteShape, Changes extends Partial<RouteShape>> = {
  readonly [Field in keyof RouteShape]: Field extends keyof Changes ? Changes[Field] : S[Field];
};

/** The input field a declared target is named by; none for a target that names no route scope. */
type TargetField<Target> =
  Target extends Readonly<{ field: infer Field extends string }>
    ? Field
    : Target extends Readonly<{ param: infer Param extends string }>
      ? Param
      : never;

/** A first permission says how the route is reached; a further one composes at its own target. */
type Permitted<
  S extends RouteShape,
  First extends Partial<RouteShape>,
  Field extends string,
> = S["permission"] extends true
  ? With<S, { composed: true; proofTargets: S["proofTargets"] | Field }>
  : With<S, First & { proofTargets: Field }>;

/** A body is declared only on a method that carries one; a GET or HEAD route is refused here. */
type BodyMethodGate<Method> = [Extract<Method, "get" | "head">] extends [never] ? unknown : never;

/** Declared invariant: measuring the variance walks every method of the chain. */
/** Refuses a body cap that is not a whole, non-negative number of bytes. */
export function assertBodyLimitBytes(maxBytes: number): void {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0)
    throw new Error("REST body limit must be a non-negative safe integer");
}

class RouteBuilder<in out Api, in out S extends RouteShape> {
  private readonly router: RestTransportRouter<
    Api,
    S["family"],
    S["strict"],
    S["familySession"],
    S["named"],
    S["needs"]
  >;
  private readonly method: S["method"];
  private readonly path: S["path"];
  private readonly operation: string;
  private readonly state: RouteState;

  constructor({
    router,
    method,
    path,
    operation,
    state = {},
  }: {
    router: RestTransportRouter<
      Api,
      S["family"],
      S["strict"],
      S["familySession"],
      S["named"],
      S["needs"]
    >;
    method: S["method"];
    path: S["path"];
    operation: string;
    state?: RouteState;
  }) {
    this.router = router;
    this.method = method;
    this.path = path;
    this.operation = operation;
    this.state = state;
  }

  withParams<Schema extends z.ZodObject>(
    schema: ExactPathSchema<S["path"], Schema> &
      DistinctSchema<Schema, S["body"]> &
      DistinctSchema<Schema, S["query"]>,
  ): RouteBuilder<Api, With<S, { params: Schema }>> {
    assertSourceUnset("params", this.state.params);
    assertPathParameters(this.path, schema);
    assertDistinctSources(schema, this.state.input);
    assertDistinctSources(schema, this.state.query);

    return new RouteBuilder<Api, With<S, { params: Schema }>>({
      router: this.router,
      method: this.method,
      path: this.path,
      operation: this.operation,
      state: {
        ...this.state,
        params: schema,
      },
    });
  }

  /**
   * A JSON array body (E1): validated as sent, and handed as `input[as]` beside the path and
   * query fields. An absent body is refused 400, as an array route is never bodiless.
   */
  withInput<Item extends z.ZodType, const Field extends string>(
    this: RouteBuilder<Api, S> & BodyMethodGate<S["method"]>,
    schema: z.ZodArray<Item>,
    options: Readonly<{ as: Field }> &
      (Field extends UnionKeys<SourceInput<S["params"]>> | UnionKeys<SourceInput<S["query"]>>
        ? never
        : unknown),
  ): RouteBuilder<
    Api,
    With<S, { method: Exclude<HttpMethod, "get" | "head">; body: RestArrayBody<Field, Item> }>
  >;
  /**
   * A JSON body. A named `mediaType` is enforced after the door, as withRawBody's is: another
   * Content-Type is refused with `mismatch` before the parser reads the body.
   */
  withInput<Schema extends SourceSchema>(
    this: RouteBuilder<Api, S> & BodyMethodGate<S["method"]>,
    schema: Schema & DistinctSchema<Schema, S["params"]> & DistinctSchema<Schema, S["query"]>,
    options?: Readonly<{ mediaType: string; mismatch?: RestMediaTypeMismatch }>,
  ): RouteBuilder<Api, With<S, { method: Exclude<HttpMethod, "get" | "head">; body: Schema }>>;
  withInput(
    declared: SourceSchema | z.ZodArray,
    options?: Readonly<{ as?: string; mediaType?: string; mismatch?: RestMediaTypeMismatch }>,
  ): unknown {
    const method = bodyMethodOf(this.method, this.path);
    assertSourceUnset("input", this.state.input);
    assertParsedBodyFree({ operation: this.operation, state: this.state });

    const { schema, arrayBody } = bodySourceOf({ operation: this.operation, declared, options });

    assertDistinctSources(this.state.params, schema);
    assertDistinctSources(this.state.query, schema);

    return new RouteBuilder<
      Api,
      With<S, { method: Exclude<HttpMethod, "get" | "head">; body: SourceSchema }>
    >({
      router: this.router,
      method,
      path: this.path,
      operation: this.operation,
      state: {
        ...this.state,
        input: schema,
        ...(arrayBody ? { arrayBody } : {}),
        ...(options?.mediaType === undefined
          ? {}
          : {
              inputMediaType: inputMediaTypeOf({
                operation: this.operation,
                mediaType: options.mediaType,
                mismatch: options.mismatch,
              }),
            }),
      },
    });
  }

  /**
   * The body is the evidence: the handler gets the exact characters or bytes sent, read once.
   * A named `mediaType` is enforced after the door: another type is refused with `mismatch`
   * (415, main's 400 where kept) or read when `accepted`; `refuses` names types refused with 415.
   */
  withRawBody<Form extends RestRawBodyForm>(
    this: RouteBuilder<Api, S> & BodyMethodGate<S["method"]>,
    form: Form,
    options: Readonly<{
      mediaType?: string;
      mismatch?: RestMediaTypeMismatch;
      refuses?: readonly string[];
      /** Why the route needs the exact body; `langwatch/raw-body-bypass` asks for it. */
      because?: string;
    }> = {},
  ): RouteBuilder<
    Api,
    With<S, { method: Exclude<HttpMethod, "get" | "head">; body: RestRawBodyDeclared<Form> }>
  > {
    const method = bodyMethodOf(this.method, this.path);
    assertSourceUnset("rawBody", this.state.rawBody);
    assertParsedBodyFree({ operation: this.operation, state: this.state });

    return new RouteBuilder<
      Api,
      With<S, { method: Exclude<HttpMethod, "get" | "head">; body: RestRawBodyDeclared<Form> }>
    >({
      router: this.router,
      method,
      path: this.path,
      operation: this.operation,
      state: {
        ...this.state,
        rawBody: rawBodyOf({ operation: this.operation, form, options }),
      },
    });
  }

  /**
   * The request carries files beside its fields, so one schema cannot describe
   * it: the fields are parsed and merged into the input as any other source is,
   * and each file part the route named is handed over beside it.
   */
  withMultipart<Fields extends z.ZodObject, const Files extends RestMultipartFiles>(
    this: RouteBuilder<Api, S> & BodyMethodGate<S["method"]>,
    multipart: Readonly<{ fields: Fields; files: Files }>,
  ): RouteBuilder<
    Api,
    With<
      S,
      { method: Exclude<HttpMethod, "get" | "head">; body: RestMultipartDeclared<Fields, Files> }
    >
  > {
    const method = bodyMethodOf(this.method, this.path);
    assertSourceUnset("multipart", this.state.multipart);
    assertParsedBodyFree({ operation: this.operation, state: this.state });
    assertDeclaredFiles({ operation: this.operation, files: multipart.files });
    assertDistinctSources(this.state.params, multipart.fields);
    assertDistinctSources(this.state.query, multipart.fields);

    return new RouteBuilder<
      Api,
      With<
        S,
        { method: Exclude<HttpMethod, "get" | "head">; body: RestMultipartDeclared<Fields, Files> }
      >
    >({
      router: this.router,
      method,
      path: this.path,
      operation: this.operation,
      state: {
        ...this.state,
        multipart: { fields: multipart.fields, files: multipart.files },
      },
    });
  }

  /**
   * How often one caller may ask. The framework owns the key, so the store
   * never decides who is limited; a policy names its window whole or not at
   * all, since one number alone would miscount against the default.
   */
  withRateLimit(policy: RestRateLimitPolicy = {}): RouteBuilder<Api, S> {
    assertSourceUnset("rateLimit", this.state.rateLimit);

    if ((policy.requests === undefined) !== (policy.seconds === undefined)) {
      throw new Error(
        `REST ${this.router.namespace}.${this.operation} declares half a rate-limit window: ` +
          "requests and seconds travel together or not at all",
      );
    }

    return new RouteBuilder<Api, S>({
      router: this.router,
      method: this.method,
      path: this.path,
      operation: this.operation,
      state: {
        ...this.state,
        rateLimit: policy,
      },
    });
  }

  /**
   * How long this route's answer stands, and the tag a family drops its own
   * entries under. Only the validated bytes are stored, so a route that writes
   * its own answer, or declares none, cannot be cached.
   */
  withCache(policy: RestCachePolicy): RouteBuilder<Api, S> {
    assertSourceUnset("cache", this.state.cache);
    assertCachePolicy({ operation: this.operation, policy });

    return new RouteBuilder<Api, S>({
      router: this.router,
      method: this.method,
      path: this.path,
      operation: this.operation,
      state: {
        ...this.state,
        cache: policy,
      },
    });
  }

  /**
   * What the tenant must hold beside the permission, asked after access at the scope it
   * resolved (refused access never reaches the plan), or, with `before: "permission"`, after
   * the door identifies. `feature` is named on the refusal; `when` narrows by input.
   */
  withEntitlement(
    entitlement: ApiEntitlement,
    options: EntitlementOptions = {},
  ): RouteBuilder<Api, S> {
    assertSourceUnset("entitlement", this.state.entitlement);

    return new RouteBuilder<Api, S>({
      router: this.router,
      method: this.method,
      path: this.path,
      operation: this.operation,
      state: {
        ...this.state,
        entitlement: { entitlement, ...options },
      },
    });
  }

  /**
   * The route mints a credential (a key, token or secret). The runtime refuses it with
   * ImpersonationCannotMintCredentialError whenever the actor carries an impersonatorId,
   * after access and before the handler.
   */
  mintsCredential(): RouteBuilder<Api, S> {
    if (this.state.mintsCredential)
      throw new Error("REST route already declared mintsCredential()");

    return new RouteBuilder<Api, S>({
      router: this.router,
      method: this.method,
      path: this.path,
      operation: this.operation,
      state: { ...this.state, mintsCredential: true },
    });
  }

  /**
   * The route reaches the per-project workflow runner. The door asks the sign-up review hold with
   * the runner gate on, so a free account the screening refused or was unsure of is refused here
   * even while screening only watches (ADR-223).
   */
  runsCode(): RouteBuilder<Api, S> {
    if (this.state.runsCode) throw new Error("REST route already declared runsCode()");

    return new RouteBuilder<Api, S>({
      router: this.router,
      method: this.method,
      path: this.path,
      operation: this.operation,
      state: { ...this.state, runsCode: true },
    });
  }

  /**
   * The route writes under its project although its permission is exempt from the aggregate
   * write guard, so the door refuses it on an aggregate (ADR-177 decision 8).
   */
  refusedOnAggregate(): RouteBuilder<Api, S> {
    if (this.state.refusedOnAggregate)
      throw new Error("REST route already declared refusedOnAggregate()");

    return new RouteBuilder<Api, S>({
      router: this.router,
      method: this.method,
      path: this.path,
      operation: this.operation,
      state: { ...this.state, refusedOnAggregate: true },
    });
  }

  /**
   * The route starts a run that spends the organization's money (models, evaluators). A staff
   * key approved without spend is refused here (ADR-202); every new run route declares this.
   */
  spends(): RouteBuilder<Api, S> {
    assertSpendUndeclared(this.state);

    return new RouteBuilder<Api, S>({
      router: this.router,
      method: this.method,
      path: this.path,
      operation: this.operation,
      state: { ...this.state, spends: true },
    });
  }

  /** A run route that spends nothing (an abort, a test delivery); the reason says why. */
  withoutSpend(reason: string): RouteBuilder<Api, S> {
    if (reason.trim().length === 0) throw new Error("REST withoutSpend needs a reason");
    assertSpendUndeclared(this.state);

    return new RouteBuilder<Api, S>({
      router: this.router,
      method: this.method,
      path: this.path,
      operation: this.operation,
      state: { ...this.state, spendExempt: reason },
    });
  }

  /**
   * The route answers what an organization's users or runs wrote (run results, stored files)
   * though its permission is a metadata one: a staff key approved without `org:content` is refused.
   */
  servesContent(): RouteBuilder<Api, S> {
    if (this.state.servesContent) throw new Error("REST route already declared servesContent()");

    return new RouteBuilder<Api, S>({
      router: this.router,
      method: this.method,
      path: this.path,
      operation: this.operation,
      state: { ...this.state, servesContent: true },
    });
  }

  /**
   * A deployment secret names no tenant: the account gates judge the one its verified raw text
   * body names (ADR-220 decision 11). Only on an `internal_secret` route that reads a raw body.
   */
  withSignedTenant(reader: RestSignedTenant): RouteBuilder<Api, S> {
    if (this.state.signedTenant) throw new Error("REST route already declared withSignedTenant()");

    return new RouteBuilder<Api, S>({
      router: this.router,
      method: this.method,
      path: this.path,
      operation: this.operation,
      state: { ...this.state, signedTenant: reader },
    });
  }

  /**
   * The sign-up review is also asked about the people behind the key a verified body names
   * (ADR-223 v27): who made it, and who it descends from. Only beside `withSignedTenant`.
   */
  withSignedKeyPeople(reader: RestSignedKeyPeople<Api>): RouteBuilder<Api, S> {
    if (this.state.signedKeyPeople) {
      throw new Error("REST route already declared withSignedKeyPeople()");
    }

    return new RouteBuilder<Api, S>({
      router: this.router,
      method: this.method,
      path: this.path,
      operation: this.operation,
      state: { ...this.state, signedKeyPeople: reader },
    });
  }

  /**
   * When `when` holds for the input, the route points a delivery of the organization's data at a
   * URL the caller names, such as a webhook: a staff key is refused it (ADR-202).
   */
  sendsToUrl(mark: RestSendsToUrl): RouteBuilder<Api, S> {
    if (this.state.sendsToUrl) throw new Error("REST route already declared sendsToUrl()");

    return new RouteBuilder<Api, S>({
      router: this.router,
      method: this.method,
      path: this.path,
      operation: this.operation,
      state: { ...this.state, sendsToUrl: mark },
    });
  }

  /**
   * Makes this create safe to retry under a caller-chosen key. The tenancy the
   * key is unique within is the scope access resolved, never a callback, so a
   * route cannot key a create outside the door it answers behind.
   */
  withIdempotency(idempotency: RestIdempotency): RouteBuilder<Api, S> {
    assertSourceUnset("idempotency", this.state.idempotency);

    return new RouteBuilder<Api, S>({
      router: this.router,
      method: this.method,
      path: this.path,
      operation: this.operation,
      state: {
        ...this.state,
        idempotency,
      },
    });
  }

  withQuery<Schema extends z.ZodObject>(
    schema: Schema & DistinctSchema<Schema, S["params"]> & DistinctSchema<Schema, S["body"]>,
  ): RouteBuilder<Api, With<S, { query: Schema }>> {
    assertSourceUnset("query", this.state.query);
    assertDistinctSources(this.state.params, schema);
    assertDistinctSources(this.state.input, schema);

    return new RouteBuilder<Api, With<S, { query: Schema }>>({
      router: this.router,
      method: this.method,
      path: this.path,
      operation: this.operation,
      state: {
        ...this.state,
        query: schema,
      },
    });
  }

  /**
   * A proof-bearing permission: the door mints the proof and the handler is handed it. A second
   * call at another route target composes (ADR-201 §2): both asked, one proof per target.
   */
  withPermission<
    const Target extends RestPermissionOptions<RestPermissionTarget> | undefined = undefined,
  >(
    permission: ProofBearingPermission,
    target?: Target,
  ): RouteBuilder<Api, Permitted<S, { permission: true; proof: true }, TargetField<Target>>>;
  /**
   * The permission this route demands, and where it is asked. `{ at: "route", param }` asks at
   * the scope the route's own path names, for a credential one tier wider than the resource.
   * `{ at: "grants" | "organization" }` are the key door's; `legacyKey` opens it to a legacy key.
   */
  withPermission(
    permission: AuthzPermission,
    target?: RestPermissionOptions,
  ): RouteBuilder<Api, Permitted<S, { permission: true }, never>>;
  /** Every one of them, asked in this order before the handler; naming an array says AND (E2). */
  withPermission(
    permissions: readonly [AuthzPermission, AuthzPermission, ...AuthzPermission[]],
    target?: RestPermissionOptions,
  ): RouteBuilder<Api, With<S, { permission: true }>>;
  /**
   * The permission the parsed input chooses (`permissionBy`, E3): the door only identifies, and
   * the choice is asked after the body, at the entry's own scope, `target`'s, or the credential's.
   */
  withPermission<const Choice extends InputPermission>(
    choice: Choice & ExactInputPermission<RouteInput<S["params"], S["query"], S["body"]>, Choice>,
    target?: RestPermissionTarget,
  ): RouteBuilder<Api, With<S, { permission: true }>>;
  /**
   * A platform-tier permission, asked at S1 of the operator's PLATFORM grant (E4); `hidden`
   * answers every refusal 404 `not_found` before the body, as the hidden family does.
   */
  withPermission<P extends PlatformTierPermission>(
    permission: P,
    target: RestPermissionPlatform,
  ): RouteBuilder<Api, With<S, { permission: true }>>;
  withPermission(
    declared: AuthzPermission | readonly AuthzPermission[] | InputPermission,
    target?: RestPermissionOptions | RestPermissionPlatform,
  ): unknown {
    const { permission, permissions, permissionBy, permissionPlatform } = this.state;
    if (permission ?? permissions ?? permissionBy ?? permissionPlatform) {
      if (target && "legacyKey" in target && target.legacyKey !== undefined) {
        throw new Error(`REST ${this.operation}: legacyKey rides on the first permission only`);
      }
      return this.#furtherPermission(declared, target);
    }

    if (target?.at === "platform") return this.#platformPermission(declared, target);

    const reach = target?.at === "grants" || target?.at === "organization" ? target.at : void 0;
    const scoped = target && "param" in target ? withoutLegacyKey(target) : void 0;
    const legacyKey = target?.legacyKey;

    if (typeof declared === "string") {
      assertNotPlatformPermission({ address: `REST ${this.operation}`, permissions: [declared] });
    }

    return new RouteBuilder<Api, With<S, { permission: true }>>({
      router: this.router,
      method: this.method,
      path: this.path,
      operation: this.operation,
      state: {
        ...this.state,
        ...permissionParts({ operation: this.operation, declared, reach }),
        ...(scoped ? { permissionTarget: scoped } : {}),
        ...(reach ? { permissionReach: reach } : {}),
        ...(legacyKey ? { legacyKeyScopes: legacyKeyScopesOf(legacyKey) } : {}),
      },
    });
  }

  /** A second permission composes only as one more route target, beside a first that names one. */
  #furtherPermission(
    declared: AuthzPermission | readonly AuthzPermission[] | InputPermission,
    target: RestPermissionOptions | RestPermissionPlatform | undefined,
  ): RouteBuilder<Api, S> {
    const { permissionTarget: first, permissions, permissionBy, permissionPlatform } = this.state;
    const composable =
      typeof declared === "string" &&
      target?.at === "route" &&
      first?.at === "route" &&
      !permissions &&
      !permissionBy &&
      !permissionPlatform &&
      !this.state.permissionReach &&
      !this.state.legacyKeyScopes;

    if (!composable) {
      throw new Error(
        `REST ${this.operation} declares withPermission() twice; a further permission is one ` +
          'permission at a route target of its own, beside a first that names { at: "route" }',
      );
    }

    assertNotPlatformPermission({ address: `REST ${this.operation}`, permissions: [declared] });

    const further = this.state.furtherPermissions ?? [];
    const named = [first, ...further.map((asked) => asked.target)].map(routeTargetField);

    if (named.includes(routeTargetField(target))) {
      throw new Error(
        `REST ${this.operation} asks a permission at "${routeTargetField(target)}" twice`,
      );
    }

    return new RouteBuilder<Api, S>({
      router: this.router,
      method: this.method,
      path: this.path,
      operation: this.operation,
      state: { ...this.state, furtherPermissions: [...further, { permission: declared, target }] },
    });
  }

  #platformPermission(
    declared: AuthzPermission | readonly AuthzPermission[] | InputPermission,
    target: RestPermissionPlatform,
  ): RouteBuilder<Api, With<S, { permission: true }>> {
    if (typeof declared !== "string") {
      throw new Error(`REST ${this.operation} asks one permission at the platform, and only one`);
    }

    const platform = platformPermissionOf({
      address: `REST ${this.operation}`,
      permission: declared,
      target,
    });

    return new RouteBuilder<Api, With<S, { permission: true }>>({
      router: this.router,
      method: this.method,
      path: this.path,
      operation: this.operation,
      state: { ...this.state, permission: declared, permissionPlatform: platform },
    });
  }

  /**
   * One more permission, asked at the scope the route's own was asked at, only when the parsed
   * input carries `field`, such as a prompt update that also moves a deployment tag. With
   * `askedBy: "handler"` the handler asks it, by `askFieldPermission(field)`, only if it uses it.
   */
  withPermissionWhenPresent({
    field,
    permission,
    askedBy = "door",
  }: Readonly<{
    field: Extract<keyof RouteInput<S["params"], S["query"], S["body"]>, string>;
    permission: AuthzPermission;
    askedBy?: RestPermissionWhenPresent["askedBy"];
  }>): RouteBuilder<Api, S> {
    const { permission: first, permissionBy, permissionPlatform, access } = this.state;
    if (!first || permissionBy || permissionPlatform || access) {
      throw new Error(
        `REST ${this.operation}: withPermissionWhenPresent follows a withPermission that names ` +
          "one permission or several",
      );
    }
    assertNotPlatformPermission({ address: `REST ${this.operation}`, permissions: [permission] });
    if (!inputCarries({ input: this.state.input, field })) {
      throw new Error(
        `REST ${this.operation} asks a permission when "${field}" is present, a field its input does not parse`,
      );
    }
    const declared = this.state.permissionsWhenPresent ?? [];
    if (declared.some((each) => each.field === field)) {
      throw new Error(`REST ${this.operation} asks a permission when "${field}" is present twice`);
    }

    return new RouteBuilder<Api, S>({
      router: this.router,
      method: this.method,
      path: this.path,
      operation: this.operation,
      state: {
        ...this.state,
        permissionsWhenPresent: [...declared, { field, permission, askedBy }],
      },
    });
  }

  /**
   * Declares how the route is reached instead of naming a permission:
   * `publicRoute` resolves no credential, so its handler gets a null actor/scope
   * and the document publishes no security requirement; `anyAuthenticated` still opens the door.
   */
  withAccess<Kind extends RouteAccess>(
    access: Kind,
  ): RouteBuilder<Api, With<S, { permission: true; access: Kind["kind"] }>> {
    return new RouteBuilder<Api, With<S, { permission: true; access: Kind["kind"] }>>({
      router: this.router,
      method: this.method,
      path: this.path,
      operation: this.operation,
      state: {
        ...this.state,
        access,
      },
    });
  }

  withVersion(version: DateVersion): RouteBuilder<Api, S> {
    assertVersionLabel(version);

    return new RouteBuilder<Api, S>({
      router: this.router,
      method: this.method,
      path: this.path,
      operation: this.operation,
      state: {
        ...this.state,
        version,
      },
    });
  }

  withDocs(docs: RestTransportDocs): RouteBuilder<Api, S> {
    return new RouteBuilder<Api, S>({
      router: this.router,
      method: this.method,
      path: this.path,
      operation: this.operation,
      state: {
        ...this.state,
        docs,
      },
    });
  }

  /** Marks this one route superseded, whatever the family declared. */
  withDeprecated(deprecated: RestDeprecation): RouteBuilder<Api, S> {
    return new RouteBuilder<Api, S>({
      router: this.router,
      method: this.method,
      path: this.path,
      operation: this.operation,
      state: {
        ...this.state,
        deprecated,
      },
    });
  }

  /**
   * Serves this path in another module's namespace (§8, R10): names the owner, why, and
   * the plan that retires it, or that it is permanent. Only a literal family may.
   */
  withSharedPath(sharedPath: RestSharedPath): RouteBuilder<Api, S> {
    for (const [field, value] of Object.entries({
      reason: sharedPath.reason,
      ...(sharedPath.permanent ? {} : { deprecate: sharedPath.deprecate }),
    })) {
      if (value.trim() === "") {
        throw new Error(
          `REST path "${this.path}" shares ${sharedPath.owner}'s namespace with a blank ${field}`,
        );
      }
    }

    return new RouteBuilder<Api, S>({
      router: this.router,
      method: this.method,
      path: this.path,
      operation: this.operation,
      state: {
        ...this.state,
        sharedPath,
      },
    });
  }

  withOutput<Schema extends OutputSchema>(
    schema: Schema,
  ): RouteBuilder<Api, With<S, { answer: Schema }>> {
    assertSourceUnset("output", this.state.output ?? this.state.answers);
    assertSchemaAnswerFree({ operation: this.operation, state: this.state });

    return new RouteBuilder<Api, With<S, { answer: Schema }>>({
      router: this.router,
      method: this.method,
      path: this.path,
      operation: this.operation,
      state: {
        ...this.state,
        output: schema,
      },
    });
  }

  /**
   * The several answers this route may give, each with the body it carries:
   * `responds({ 200: report, 503: report })`; the handler returns `{ status, body }`.
   * `refusal` writes the route's refusals in a wire it keeps (Q31), as a protocol route's does.
   */
  responds<const Answers extends RestRouteAnswers>(
    answers: Answers,
    options: Readonly<{ refusal?: RestProtocolRefusal }> = {},
  ): RouteBuilder<Api, With<S, { answer: Answers }>> {
    assertSourceUnset("output", this.state.output ?? this.state.answers);
    assertSchemaAnswerFree({ operation: this.operation, state: this.state });
    assertDeclaredAnswers({ operation: this.operation, answers });

    return new RouteBuilder<Api, With<S, { answer: Answers }>>({
      router: this.router,
      method: this.method,
      path: this.path,
      operation: this.operation,
      state: {
        ...this.state,
        answers,
        ...(options.refusal ? { refusal: options.refusal } : {}),
      },
    });
  }

  /**
   * The route writes its own body, so no schema describes it: the handler
   * returns `{ status, headers, body }` or a whole `Response` it is
   * forwarding, and the document publishes the media types it names.
   */
  withRawResponse(
    options: Readonly<{ produces: string | readonly string[] }>,
  ): RouteBuilder<Api, With<S, { answer: RestRawAnswerDeclared }>> {
    assertSourceUnset("rawResponse", this.state.rawResponse);
    assertSchemaAnswerFree({ operation: this.operation, state: this.state });

    const produces = typeof options.produces === "string" ? [options.produces] : options.produces;

    assertProduces({ operation: this.operation, produces });

    return new RouteBuilder<Api, With<S, { answer: RestRawAnswerDeclared }>>({
      router: this.router,
      method: this.method,
      path: this.path,
      operation: this.operation,
      state: {
        ...this.state,
        rawResponse: { produces: [...produces] },
      },
    });
  }

  /**
   * The kind of answer this route gives when it is not JSON. The handler is
   * handed the one producer that makes that kind, and can return nothing else:
   * there is no second way to write bytes, events, a redirect or a foreign wire.
   */
  withResponse<
    const Kind extends RestResponseKind,
    const Produces extends string | readonly string[] = string,
  >(
    kind: Kind,
    options: RestResponseOptions<Kind, Produces>,
  ): RouteBuilder<Api, With<S, { answer: RestResponseDeclared<Kind, Produces> }>> {
    assertSourceUnset("response", this.state.response);
    assertSchemaAnswerFree({ operation: this.operation, state: this.state });

    const declared = declaredProduces(options);
    const named = declared === undefined ? defaultProducesFor(kind) : declared;

    assertResponseKind({
      operation: this.operation,
      kind,
      produces: named,
      because: declaredReason(options),
    });

    return new RouteBuilder<Api, With<S, { answer: RestResponseDeclared<Kind, Produces> }>>({
      router: this.router,
      method: this.method,
      path: this.path,
      operation: this.operation,
      state: {
        ...this.state,
        response: {
          kind,
          produces: [...named],
          ...(declaredReason(options) === undefined ? {} : { because: declaredReason(options) }),
          ...(declaredRefusal(options) === undefined ? {} : { refusal: declaredRefusal(options) }),
        },
      },
    });
  }

  /**
   * Every method this one declaration answers. `["GET", "HEAD"]` is the twin a
   * reader publishes: Hono answers HEAD from the GET route, and the runtime
   * drops the body it would have written rather than leaving the stream open.
   */
  methods(names: readonly RestMethodName[]): RouteBuilder<Api, S> {
    const methods = names.map((name) => name.toLowerCase() as HttpMethod);

    assertSourceUnset("methods", this.state.methods);
    assertDeclaredMethods({ operation: this.operation, method: this.method, methods });

    return new RouteBuilder<Api, S>({
      router: this.router,
      method: this.method,
      path: this.path,
      operation: this.operation,
      state: {
        ...this.state,
        methods,
      },
    });
  }

  /**
   * One path, whatever method arrives: an alias that rewrites and forwards, a
   * handshake whose own library terminates the request. It publishes no
   * operation, because it has none to publish, and writes its own answer.
   */
  anyMethod(): RouteBuilder<Api, S> {
    return new RouteBuilder<Api, S>({
      router: this.router,
      method: this.method,
      path: this.path,
      operation: this.operation,
      state: {
        ...this.state,
        anyMethod: true,
      },
    });
  }

  handle<TResult extends RouteResult<S["answer"]>>(
    this: [
      RouteReady<S["path"], S["params"], S["permission"]>,
      JsonDeclarationsReady<S["strict"], S["body"], S["answer"], S["access"]>,
    ] extends [true, true]
      ? RouteBuilder<Api, S>
      : never,
    handler: (
      args: HandlerArgumentsFor<
        S["access"],
        RouteInput<S["params"], S["query"], S["body"]>,
        Api,
        S["door"],
        S["session"]
      > &
        KeyArguments<S["key"]> &
        ProofArguments<S["proof"]> &
        TargetProofArguments<S["composed"], S["proofTargets"]> &
        RawBodyArguments<S["body"]> &
        MultipartArguments<S["body"]> &
        RawResponseArguments<S["answer"]> &
        ResponseArguments<S["answer"]>,
      ...context: MiddlewareContextValues<S["middleware"]>
    ) => TResult & OutputResultCheck<S["answer"], TResult>,
  ): RestTransportRouter<
    Api,
    S["family"],
    S["strict"],
    S["familySession"],
    S["named"] | (S["access"] extends "public" ? never : S["door"]),
    S["needs"] | ProvidedContexts<S["middleware"]>
  > {
    assertRouteReady({
      method: this.method,
      path: this.path,
      operation: this.operation,
      state: this.state,
    });
    assertSignedTenantDoor({
      operation: this.operation,
      state: this.state,
      door: this.state.credential ?? this.router.credential,
    });

    this.router.assertRouteAvailable(
      this.state.methods ?? [this.method],
      this.path,
      this.operation,
    );

    const session = this.state.credential === undefined ? this.router.session : this.state.session;

    this.router.routes.push({
      method: this.method,
      path: this.path,
      operation: this.operation,
      version: this.state.version ?? this.router.version,
      ...(this.state.docs ? { docs: this.state.docs } : {}),
      ...(this.state.params ? { params: this.state.params } : {}),
      ...(this.state.input ? { input: this.state.input } : {}),
      ...(this.state.arrayBody ? { arrayBody: this.state.arrayBody } : {}),
      ...(this.state.inputMediaType ? { inputMediaType: this.state.inputMediaType } : {}),
      ...(this.state.query ? { query: this.state.query } : {}),
      ...accessParts(this.state),
      output: this.state.output ?? successAnswerOf(this.state.answers) ?? z.void(),
      ...declaredParts(this.state),
      methods: this.state.methods ?? [this.method],
      ...(this.state.anyMethod ? { anyMethod: true } : {}),
      ...(this.state.status === void 0 ? {} : { status: this.state.status }),
      ...(this.state.middleware ? { middleware: this.state.middleware } : {}),
      ...(this.state.bodyLimit ? { bodyLimit: this.state.bodyLimit } : {}),
      ...(this.state.deprecated ? { deprecated: this.state.deprecated } : {}),
      ...(this.state.sharedPath ? { sharedPath: this.state.sharedPath } : {}),
      ...(session ? { session } : {}),
      handler: handler as ErasedHandler,
    });

    return this.router;
  }

  withStatus(status: ContentfulStatusCode): RouteBuilder<Api, S> {
    if (!Number.isInteger(status) || status < 200 || status > 299) {
      throw new Error(
        "REST JSON success status must be 200–299 except 204; omit output for no content",
      );
    }

    return new RouteBuilder<Api, S>({
      router: this.router,
      method: this.method,
      path: this.path,
      operation: this.operation,
      state: {
        ...this.state,
        status,
      },
    });
  }

  withBodyLimit(
    limit: Readonly<{ maxBytes: number | ((app: Api) => number); onExceeded?(): Error }>,
  ): RouteBuilder<Api, S> {
    if (typeof limit.maxBytes === "number") assertBodyLimitBytes(limit.maxBytes);

    return new RouteBuilder<Api, S>({
      router: this.router,
      method: this.method,
      path: this.path,
      operation: this.operation,
      state: {
        ...this.state,
        bodyLimit: {
          maxBytes:
            typeof limit.maxBytes === "number"
              ? limit.maxBytes
              : (limit.maxBytes as RestBodyLimitResolver),
          onExceeded: limit.onExceeded ?? (() => new PayloadTooLargeError()),
        },
      },
    });
  }

  withHeaders<Schema extends z.ZodObject>(schema: Schema) {
    const headers: MiddlewareContext<`headers:${string}`, Schema> & { readonly source: "headers" } =
      Object.freeze({ name: `headers:${this.operation}`, schema, source: "headers" });

    return this.withMiddlewareContext(headers);
  }

  withMiddlewareContext<const Added extends readonly MiddlewareContext[]>(
    ...middleware: Added
  ): RouteBuilder<Api, With<S, { middleware: [...S["middleware"], ...Added] }>> {
    return new RouteBuilder<Api, With<S, { middleware: [...S["middleware"], ...Added] }>>({
      router: this.router,
      method: this.method,
      path: this.path,
      operation: this.operation,
      state: {
        ...this.state,
        middleware: [...(this.state.middleware ?? []), ...middleware],
      },
    });
  }

  /**
   * The door THIS route answers behind, where it differs from the family's own:
   * retypes actor/scope through `DOOR_SCOPE_TIER`. A `session` schema types and parses
   * the session that door hands beside the actor; the family's does not carry over.
   */
  withCredential<
    NewDoor extends RestDoorCredential,
    NewSession extends RouteSession = Missing,
    Key extends boolean = false,
  >(
    credential: NewDoor,
    // `session` is named again so the schema infers through the conditional options type.
    options?: RouteCredentialOptions<NewDoor, NewSession> &
      Readonly<{ key?: Key; session?: NewSession }>,
  ): RouteBuilder<Api, With<S, { door: NewDoor; session: NewSession; key: Key }>> {
    assertSourceUnset("credential", this.state.credential);
    const address = `REST ${this.operation}`;

    if (options?.key !== undefined && (options.key !== true || !isKeyDoor(credential))) {
      throw new Error(`${address} reads the key of the "${credential}" door, which resolves none`);
    }

    if (options?.keyKinds !== undefined && credential !== "project") {
      throw new Error(
        `${address} admits key kinds behind the "${credential}" door; only the project door tells them apart`,
      );
    }

    const keyKinds = options?.keyKinds ? keyKindsOf({ address, kinds: options.keyKinds }) : void 0;

    return new RouteBuilder<Api, With<S, { door: NewDoor; session: NewSession; key: Key }>>({
      router: this.router,
      method: this.method,
      path: this.path,
      operation: this.operation,
      state: {
        ...this.state,
        credential,
        ...(options?.session ? { session: options.session } : {}),
        ...(options?.key ? { key: true as const } : {}),
        ...(keyKinds ? { keyKinds } : {}),
      },
    });
  }

  /**
   * The trail this route leaves. The runtime writes the row from the actor, the
   * route's own parameters and the answer's id, so the App carries none of it;
   * a declared action with no audit sink on the runtime is refused at mount.
   */
  withAudit(action: string): RouteBuilder<Api, S> {
    assertAuditAction(action);
    assertAuditUndeclared(this.state);

    return new RouteBuilder<Api, S>({
      router: this.router,
      method: this.method,
      path: this.path,
      operation: this.operation,
      state: {
        ...this.state,
        audit: action,
      },
    });
  }

  /**
   * The route removes or disables a record, so a Langy session key runs it only once the person
   * clicked Yes on a card for that record (spec: specs/langy/langy-delete-confirmation.feature).
   * Every other credential is not asked.
   */
  withConfirmation(mark: RestConfirmation<Api>): RouteBuilder<Api, S> {
    assertConfirmationMark({ address: `REST ${this.operation}`, mark });
    assertConfirmationUndeclared(this.state);

    return new RouteBuilder<Api, S>({
      router: this.router,
      method: this.method,
      path: this.path,
      operation: this.operation,
      state: { ...this.state, confirmation: mark },
    });
  }

  /**
   * The route can switch on something that keeps spending, so a Langy session key runs it only
   * once the person clicked Yes on a card for that request
   * (spec: specs/langy/langy-spending-confirmation.feature).
   */
  confirmsSpending(mark: RestSpendingConfirmation<Api>): RouteBuilder<Api, S> {
    assertCardWords({ address: `REST ${this.operation}`, mark });

    return new RouteBuilder<Api, S>({
      router: this.router,
      method: this.method,
      path: this.path,
      operation: this.operation,
      state: { ...this.state, spendingConfirmation: mark },
    });
  }

  /** The route removes something, yet a Langy key never reaches it; the reason says why. */
  withoutConfirmation(reason: string): RouteBuilder<Api, S> {
    if (reason.trim().length === 0) throw new Error("REST withoutConfirmation needs a reason");
    assertConfirmationUndeclared(this.state);

    return new RouteBuilder<Api, S>({
      router: this.router,
      method: this.method,
      path: this.path,
      operation: this.operation,
      state: { ...this.state, confirmationExempt: reason },
    });
  }

  /**
   * The write route never removes or disables a record, whatever its body says, so no click is
   * asked. A route that can switch something off declares withConfirmation with a `when` instead.
   */
  keepsRecords(): RouteBuilder<Api, S> {
    assertConfirmationUndeclared(this.state);

    return new RouteBuilder<Api, S>({
      router: this.router,
      method: this.method,
      path: this.path,
      operation: this.operation,
      state: { ...this.state, keepsRecords: true },
    });
  }

  /**
   * The route leaves no audit row, and the reason says why: ingestion, a read sent as a POST,
   * a run, or another service's webhook. A write route declares this or `withAudit`.
   */
  withoutAudit(reason: string): RouteBuilder<Api, S> {
    if (reason.trim().length === 0) throw new Error("REST withoutAudit needs a reason");
    assertAuditUndeclared(this.state);

    return new RouteBuilder<Api, S>({
      router: this.router,
      method: this.method,
      path: this.path,
      operation: this.operation,
      state: { ...this.state, auditExempt: reason },
    });
  }
}

const WRITE_METHODS: ReadonlySet<HttpMethod> = new Set(["post", "put", "patch", "delete"]);

/** The `withoutAudit` reason of a read the route takes as a POST (a search, a query). */
export const READ_SENT_AS_A_POST = "read sent as a POST";

/** The `withoutAudit` reason of a route that starts a run. */
export const RUN_NOT_A_CHANGE = "run, not a change";

/**
 * Whether the route changes something, from what it declared: a read method, or a POST whose
 * `withoutAudit` says it is a read, is none. The staff gate decides from this (ADR-202).
 */
export function routeWrites(
  route: Pick<RestTransportRoute<unknown>, "method" | "methods" | "auditExempt">,
): boolean {
  if (route.auditExempt === READ_SENT_AS_A_POST) return false;

  return (route.methods ?? [route.method]).some((each) => WRITE_METHODS.has(each));
}

/** A run route says whether it spends: `spends()`, or `withoutSpend("<reason>")` (ADR-202). */
function assertSpendDeclared({ operation, state }: { operation: string; state: RouteState }): void {
  if (state.spendingConfirmation && !state.spends) {
    throw new Error(`REST ${operation} declares confirmsSpending(), so it declares spends() too`);
  }
  if (state.auditExempt !== RUN_NOT_A_CHANGE) return;
  if (state.spends || state.spendExempt !== void 0) return;

  throw new Error(
    `REST ${operation} starts a run: declare spends() or withoutSpend("<why it spends nothing>")`,
  );
}

/** A route says once whether it spends. */
function assertSpendUndeclared(state: RouteState): void {
  if (state.spends || state.spendExempt !== void 0) {
    throw new Error("REST route already declared spends() or withoutSpend()");
  }
}

/** A write route says whether it leaves a trail (E11): `withAudit` or `withoutAudit`. */
function assertAuditDeclared({
  method,
  operation,
  state,
}: {
  method: HttpMethod;
  operation: string;
  state: RouteState;
}): void {
  const writes = (state.methods ?? [method]).some((each) => WRITE_METHODS.has(each));
  if (!writes || state.audit !== void 0 || state.auditExempt !== void 0) return;

  throw new Error(
    `REST ${operation} is a write route: declare withAudit("<action>") or withoutAudit("<reason>")`,
  );
}

/** What an audit action names when the route removes or disables a record. */
/**
 * Every write route declares withConfirmation, withoutConfirmation or keepsRecords; nothing is
 * guessed from names. A DELETE always removes. Spec: specs/langy/langy-delete-confirmation.feature
 */
function assertConfirmationDeclared({
  method,
  operation,
  state,
}: {
  method: HttpMethod;
  operation: string;
  state: RouteState;
}): void {
  const methods = state.methods ?? [method];
  if (state.keepsRecords && methods.includes("delete")) {
    throw new Error(`REST ${operation} is a DELETE, so it cannot declare keepsRecords()`);
  }
  if (!methods.some((each) => WRITE_METHODS.has(each))) return;
  if (state.confirmation !== void 0 || state.confirmationExempt !== void 0) return;
  if (state.keepsRecords) return;

  throw new Error(
    `REST ${operation} is a write route: declare withConfirmation({...}), ` +
      'withoutConfirmation("<why a Langy key never reaches it>") or keepsRecords()',
  );
}

/** A route says once whether it asks for a click. */
function assertConfirmationUndeclared(state: RouteState): void {
  if (
    state.confirmation !== void 0 ||
    state.confirmationExempt !== void 0 ||
    state.keepsRecords !== void 0
  ) {
    throw new Error(
      "REST route already declared withConfirmation(), withoutConfirmation() or keepsRecords()",
    );
  }
}

/** A route says once whether it leaves a trail. */
function assertAuditUndeclared(state: RouteState): void {
  if (state.audit !== void 0 || state.auditExempt !== void 0) {
    throw new Error("REST route already declared withAudit() or withoutAudit()");
  }
}

/**
 * An audit action names what happened, as `<subject>.<verb>`: the trail is read
 * by subject, and a free-form sentence cannot be grouped.
 */
function assertAuditAction(action: string): void {
  if (!/^[a-z][a-zA-Z0-9_-]*(\.[a-z][a-zA-Z0-9_-]*)+$/.test(action)) {
    throw new Error(`REST audit action "${action}" must be dotted segments, as a tRPC path is`);
  }
}

/**
 * What the route declared about its body, its answer and its two capabilities,
 * as the fields a declared route carries: present exactly when declared.
 */
/** The access kind a route named, or its permission with where and how far it is asked. */
function accessParts(
  state: RouteState,
): Pick<
  RestTransportRoute<unknown>,
  | "access"
  | "permission"
  | "permissions"
  | "permissionBy"
  | "permissionTarget"
  | "furtherPermissions"
  | "permissionsWhenPresent"
  | "permissionReach"
  | "permissionPlatform"
> {
  if (state.access) return { access: state.access };

  if (state.permissionPlatform) {
    return {
      permission: state.permissionPlatform.permission,
      permissionPlatform: state.permissionPlatform,
    };
  }

  if (state.permissionBy) {
    return {
      permissionBy: state.permissionBy,
      ...(state.permissionTarget ? { permissionTarget: state.permissionTarget } : {}),
    };
  }

  return {
    permission: permissionOf(state.permission),
    ...(state.permissions ? { permissions: state.permissions } : {}),
    ...(state.permissionTarget ? { permissionTarget: state.permissionTarget } : {}),
    ...(state.furtherPermissions ? { furtherPermissions: state.furtherPermissions } : {}),
    ...(state.permissionsWhenPresent
      ? { permissionsWhenPresent: state.permissionsWhenPresent }
      : {}),
    ...(state.permissionReach ? { permissionReach: state.permissionReach } : {}),
  };
}

/** Whether the route's body schema names `field` at its top level, through an intersection. */
function inputCarries({ input, field }: { input: unknown; field: string }): boolean {
  if (input instanceof z.ZodObject) return Object.hasOwn(input.shape, field);
  if (input instanceof z.ZodIntersection) {
    return (
      inputCarries({ input: input.def.left, field }) ||
      inputCarries({ input: input.def.right, field })
    );
  }

  return false;
}

function declaredParts(state: RouteState): Partial<RestTransportRoute<unknown>> {
  return {
    ...(state.answers ? { answers: state.answers } : {}),
    ...(state.rawBody ? { rawBody: state.rawBody } : {}),
    ...(state.multipart ? { multipart: state.multipart } : {}),
    ...(state.rateLimit ? { rateLimit: state.rateLimit } : {}),
    ...(state.cache ? { cache: state.cache } : {}),
    ...(state.idempotency ? { idempotency: state.idempotency } : {}),
    ...(state.rawResponse ? { rawResponse: state.rawResponse } : {}),
    ...(state.response ? { response: state.response } : {}),
    ...(state.refusal ? { refusal: state.refusal } : {}),
    ...doorParts(state),
  };
}

/** Where the permission is asked, without the legacy key scopes that ride beside it. */
function withoutLegacyKey(
  target: RestPermissionTarget & Readonly<{ legacyKey?: RestLegacyKeyScopes }>,
): RestPermissionTarget {
  const { legacyKey: _, ...where } = target;
  return where;
}

/** The legacy key scopes as the route stores them: always a non-empty list. */
function legacyKeyScopesOf(scopes: RestLegacyKeyScopes): readonly [string, ...string[]] {
  return typeof scopes === "string" ? [scopes] : scopes;
}

/** What the staff access gate reads of a route: whether it spends, serves content, sends out. */
function staffParts(state: RouteState): Partial<RestTransportRoute<unknown>> {
  return {
    ...(state.spends ? { spends: state.spends } : {}),
    ...(state.spendExempt ? { spendExempt: state.spendExempt } : {}),
    ...(state.servesContent ? { servesContent: state.servesContent } : {}),
    ...(state.sendsToUrl ? { sendsToUrl: state.sendsToUrl } : {}),
  };
}

/** What the account gates read of a deployment secret's signed body: its tenant, and its key. */
function signedBodyParts(state: RouteState): Partial<RestTransportRoute<unknown>> {
  return {
    ...(state.signedTenant ? { signedTenant: state.signedTenant } : {}),
    ...(state.signedKeyPeople
      ? { signedKeyPeople: state.signedKeyPeople as RestSignedKeyPeople<unknown> }
      : {}),
  };
}

/** What the door reads of a route beyond its permission: gates, credential, audit. */
function doorParts(state: RouteState): Partial<RestTransportRoute<unknown>> {
  return {
    ...(state.entitlement ? { entitlement: state.entitlement } : {}),
    ...(state.mintsCredential ? { mintsCredential: state.mintsCredential } : {}),
    ...(state.runsCode ? { runsCode: state.runsCode } : {}),
    ...(state.refusedOnAggregate ? { refusedOnAggregate: state.refusedOnAggregate } : {}),
    ...signedBodyParts(state),
    ...staffParts(state),
    ...(state.legacyKeyScopes ? { legacyKeyScopes: state.legacyKeyScopes } : {}),
    ...(state.credential ? { credential: state.credential } : {}),
    ...(state.key ? { key: state.key } : {}),
    ...(state.keyKinds ? { keyKinds: state.keyKinds } : {}),
    ...(state.audit ? { audit: state.audit } : {}),
    ...(state.auditExempt ? { auditExempt: state.auditExempt } : {}),
    ...(state.confirmation
      ? { confirmation: state.confirmation as RestConfirmation<unknown> }
      : {}),
    ...(state.spendingConfirmation
      ? { spendingConfirmation: state.spendingConfirmation as RestSpendingConfirmation<unknown> }
      : {}),
    ...(state.confirmationExempt ? { confirmationExempt: state.confirmationExempt } : {}),
    ...(state.keepsRecords ? { keepsRecords: true as const } : {}),
  };
}

/** A route just opened on a family's door: nothing declared but its address. */
type OpenRoute<
  Api,
  Method extends HttpMethod,
  Path extends string,
  Door extends RestDoorCredential,
  StrictJsonSchemas extends boolean,
  Session extends RouteSession,
  Named extends RestDoorCredential,
  Needs extends MiddlewareContext,
> = RouteBuilder<
  Api,
  {
    method: Method;
    path: Path;
    params: Missing;
    body: Missing;
    query: Missing;
    answer: Missing;
    permission: false;
    proof: false;
    composed: false;
    proofTargets: never;
    middleware: [];
    access: "scoped";
    family: Door;
    door: Door;
    familySession: Session;
    session: Session;
    key: false;
    strict: StrictJsonSchemas;
    named: Named;
    needs: Needs;
  }
>;

class RestTransportRouter<
  Api,
  Door extends RestDoorCredential = "project",
  StrictJsonSchemas extends boolean = false,
  Session extends RouteSession = Missing,
  Named extends RestDoorCredential = never,
  Needs extends MiddlewareContext = never,
> {
  readonly routes: RestTransportRoute<Api>[] = [];
  private addressing: RestAddressing = "dated";
  private v1Twin = true;
  private root = false;
  private generation = DEFAULT_GENERATION;
  private deprecated: RestDeprecation | undefined;
  private bareDeprecated = false;

  private readonly api: FeatureApiWitness<Api>;
  readonly namespace: string;
  readonly version: DateVersion;
  readonly credential: Door;
  /** Holds what `Session` types; `undefined` exactly when the family declared no session. */
  readonly session: RouteSession;

  constructor({
    api,
    namespace,
    version,
    credential,
    session,
  }: {
    api: FeatureApiWitness<Api>;
    namespace: string;
    version: DateVersion;
    credential: Door;
    session: RouteSession;
  }) {
    this.api = api;
    this.namespace = namespace;
    this.version = version;
    this.credential = credential;
    this.session = session;
  }

  /**
   * The door this family's routes answer behind, declared before the first route: a
   * handler reads `scope.tier` as the door's tier and `session` as this schema's output.
   */
  withCredential<NewDoor extends RestDoorCredential, NewSession extends RouteSession = Missing>(
    credential: NewDoor,
    options?: Readonly<{ session: NewSession }>,
  ): RestTransportRouter<Api, NewDoor, StrictJsonSchemas, NewSession> {
    if (this.routes.length > 0) {
      throw new Error(`REST "${this.namespace}" must declare its credential before its routes`);
    }

    const router = new RestTransportRouter<Api, NewDoor, StrictJsonSchemas, NewSession>({
      api: this.api,
      namespace: this.namespace,
      version: this.version,
      credential,
      session: options?.session,
    });

    router.addressing = this.addressing;
    router.v1Twin = this.v1Twin;
    router.root = this.root;
    router.generation = this.generation;
    router.deprecated = this.deprecated;
    router.bareDeprecated = this.bareDeprecated;

    return router;
  }

  /**
   * How the family is addressed. Declared before the first route, because it
   * decides which paths every route in the family answers at, and what it may
   * say about its twin and its generation.
   */
  withAddressing(
    addressing: RestAddressing,
    options: RestAddressingOptions = {},
  ): RestTransportRouter<Api, Door, StrictJsonSchemas, Session, Named, Needs> {
    if (this.routes.length > 0) {
      throw new Error(`REST "${this.namespace}" must declare its addressing before its routes`);
    }

    assertAddressingOptions({ namespace: this.namespace, addressing, options });

    this.addressing = addressing;
    this.v1Twin = options.v1Twin ?? true;
    this.root = options.root ?? false;
    this.generation = options.generation ?? DEFAULT_GENERATION;
    this.bareDeprecated = options.bareDeprecated ?? false;

    return this;
  }

  /** Marks every route of the family superseded by `successor`. */
  withDeprecated(
    deprecated: RestDeprecation,
  ): RestTransportRouter<Api, Door, StrictJsonSchemas, Session, Named, Needs> {
    this.deprecated = deprecated;

    return this;
  }

  /** The inert declaration a feature installer retains and a process mounts. */
  build(): Readonly<{
    protocol: "rest";
    namespace: string;
    router: () => RestTransportDeclaration<Api, Named, Needs>;
  }> {
    const declaration: RestTransportDeclaration<Api, Named, Needs> = {
      protocol: "rest",
      api: this.api,
      namespace: this.namespace,
      version: this.version,
      addressing: this.addressing,
      v1Twin: this.v1Twin,
      ...(this.bareDeprecated ? { bareDeprecated: true as const } : {}),
      generation: this.generation,
      credential: this.credential,
      ...(this.deprecated ? { deprecated: this.deprecated } : {}),
      routes: this.routes,
    };

    return { protocol: "rest", namespace: this.namespace, router: () => declaration };
  }

  get<Path extends string>(
    path: Path,
    operation: string,
  ): OpenRoute<Api, "get", Path, Door, StrictJsonSchemas, Session, Named, Needs> {
    assertSupportedPath({
      path,
      addressing: this.addressing,
      root: this.root,
      namespace: this.namespace,
    });

    return new RouteBuilder({ router: this, method: "get", path, operation });
  }

  patch<Path extends string>(
    path: Path,
    operation: string,
  ): OpenRoute<Api, "patch", Path, Door, StrictJsonSchemas, Session, Named, Needs> {
    assertSupportedPath({
      path,
      addressing: this.addressing,
      root: this.root,
      namespace: this.namespace,
    });

    return new RouteBuilder({ router: this, method: "patch", path, operation });
  }

  post<Path extends string>(
    path: Path,
    operation: string,
  ): OpenRoute<Api, "post", Path, Door, StrictJsonSchemas, Session, Named, Needs> {
    assertSupportedPath({
      path,
      addressing: this.addressing,
      root: this.root,
      namespace: this.namespace,
    });

    return new RouteBuilder({ router: this, method: "post", path, operation });
  }

  put<Path extends string>(
    path: Path,
    operation: string,
  ): OpenRoute<Api, "put", Path, Door, StrictJsonSchemas, Session, Named, Needs> {
    assertSupportedPath({
      path,
      addressing: this.addressing,
      root: this.root,
      namespace: this.namespace,
    });

    return new RouteBuilder({ router: this, method: "put", path, operation });
  }

  delete<Path extends string>(
    path: Path,
    operation: string,
  ): OpenRoute<Api, "delete", Path, Door, StrictJsonSchemas, Session, Named, Needs> {
    assertSupportedPath({
      path,
      addressing: this.addressing,
      root: this.root,
      namespace: this.namespace,
    });

    return new RouteBuilder({ router: this, method: "delete", path, operation });
  }

  assertRouteAvailable(methods: readonly HttpMethod[], path: string, operation: string): void {
    const taken = this.routes
      .filter((route) => route.path === path)
      .flatMap((route) => route.methods ?? [route.method]);

    const clash = methods.find((method) => taken.includes(method));

    if (clash) {
      throw new Error(`REST ${clash.toUpperCase()} ${path} is already registered`);
    }

    if (this.routes.some((route) => route.operation === operation)) {
      throw new Error(`REST operation "${operation}" is already registered`);
    }
  }
}

/**
 * Opens a feature's REST surface. Each route is one complete declaration —
 * method, path, sources, permission, answer and documentation - because REST
 * shares no declaration with a browser client the way tRPC does.
 */
export function defineRestRouter<Api, StrictJsonSchemas extends boolean = false>(
  api: FeatureApiWitness<Api>,
) {
  return {
    /** The family's own path segment: the routes answer under `/api/<namespace>`. */
    withNamespace(namespace: string) {
      assertNamespace(namespace);

      return {
        withVersion(version: DateVersion): RestTransportRouter<Api, "project", StrictJsonSchemas> {
          assertVersionLabel(version);

          return new RestTransportRouter<Api, "project", StrictJsonSchemas>({
            api,
            namespace,
            version,
            credential: "project",
            session: undefined,
          });
        },
      };
    },
  };
}

function assertNamespace(namespace: string): void {
  if (!/^[a-z][a-z0-9-]*$/.test(namespace)) {
    throw new Error(`REST namespace "${namespace}" must be lower kebab case`);
  }
}

function assertPathParameters(path: string, schema: z.ZodObject): void {
  const expected = [...path.matchAll(/:([A-Za-z0-9_]+)/g)].map((match) => match[1]!);
  const actual = Object.keys(schema.shape);

  if (expected.length !== actual.length || expected.some((name) => !actual.includes(name))) {
    throw new Error(`REST path "${path}" parameters must exactly match withParams()`);
  }
}

function assertSupportedPath({
  path,
  addressing,
  root,
  namespace,
}: {
  path: string;
  addressing: RestAddressing;
  root: boolean;
  namespace: string;
}): void {
  if (/:[A-Za-z0-9_]+[?+*]/.test(path)) {
    throw new Error(`REST path "${path}" uses unsupported optional or repeated parameters`);
  }

  if (addressing !== "literal") return;

  // A literal family owns no prefix, so its routes ARE their addresses. A path
  // of one segment is the relative one a namespaced family would have written,
  // and here it would hang the route off the root of the process - which is
  // exactly what a family that declared `root` means to do.
  const segments = path.split("/").filter((segment) => segment.length > 0);
  const shortest = root ? 1 : 2;

  if (!path.startsWith("/") || segments.length < shortest) {
    throw new Error(
      `REST "${namespace}" publishes its paths literally, so "${path}" must be the whole ` +
        "address it answers at, from the root",
    );
  }
}

function assertDistinctSources(
  left: SourceSchema | undefined,
  right: SourceSchema | undefined,
): void {
  if (!left || !right) return;

  const rightKeys = new Set(sourceKeys(right));
  const duplicate = sourceKeys(left).find((key) => rightKeys.has(key));

  if (duplicate) {
    throw new Error(`REST input field "${duplicate}" is declared by multiple sources`);
  }
}

function sourceKeys(schema: SourceSchema): string[] {
  if (schema instanceof z.ZodIntersection) {
    return [...sourceKeys(schema.def.left), ...sourceKeys(schema.def.right)];
  }

  return schema instanceof z.ZodObject
    ? Object.keys(schema.shape)
    : schema.options.flatMap((option) => Object.keys(option.shape));
}

function assertSourceUnset(source: string, schema: unknown): void {
  if (schema !== void 0) {
    throw new Error(
      `REST route already declared with${source[0]!.toUpperCase()}${source.slice(1)}()`,
    );
  }
}

/** A media type the check can compare a Content-Type against: one essence, no parameters. */
const MEDIA_TYPE_ESSENCE = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/;

/**
 * A raw body as declared: a named media type is enforced, its form's default only published.
 * A refusal for a type never named, or a type no Content-Type could equal, refuses to build.
 */
function rawBodyOf({
  operation,
  form,
  options,
}: {
  operation: string;
  form: RestRawBodyForm;
  options: Readonly<{
    mediaType?: string;
    mismatch?: RestMediaTypeMismatch;
    refuses?: readonly string[];
  }>;
}): RestRawBody {
  const { mediaType, mismatch, refuses } = options;
  const refused = refuses === undefined ? {} : { refuses: refusedOf({ operation, options }) };

  if (mediaType === undefined) {
    if (mismatch !== undefined) {
      throw new Error(
        `REST ${operation} declares how it refuses another media type, and names none it reads`,
      );
    }

    return { form, mediaType: DEFAULT_RAW_MEDIA_TYPE[form], ...refused };
  }

  return { form, ...namedMediaType({ operation, mediaType, mismatch }), ...refused };
}

/** The media types a raw body refuses by name: single essences, beside a type it reads anyway. */
function refusedOf({
  operation,
  options,
}: {
  operation: string;
  options: Readonly<{
    mediaType?: string;
    mismatch?: RestMediaTypeMismatch;
    refuses?: readonly string[];
  }>;
}): readonly string[] {
  if (options.mediaType !== undefined && options.mismatch !== "accepted") {
    throw new Error(`REST ${operation} refuses media types by name beside the one it enforces`);
  }

  return (options.refuses ?? []).map((refused) => {
    const essence = refused.toLowerCase();

    if (!MEDIA_TYPE_ESSENCE.test(essence)) {
      throw new Error(`REST ${operation} refuses "${refused}", which names no single media type`);
    }

    return essence;
  });
}

type NamedMediaType = Readonly<{
  operation: string;
  mediaType: string;
  mismatch?: RestMediaTypeMismatch | undefined;
}>;

/** A named media type as one lower-cased essence, refused with 415 unless told otherwise. */
function namedMediaType({ operation, mediaType, mismatch }: NamedMediaType): RestInputMediaType {
  const essence = mediaType.toLowerCase();

  if (!MEDIA_TYPE_ESSENCE.test(essence)) {
    throw new Error(
      `REST ${operation} reads its body as "${mediaType}", which names no single media type`,
    );
  }

  return { mediaType: essence, mismatch: mismatch ?? "unsupported_media_type" };
}

/** The only media types the JSON parser reads (Hono's validator); any other is handed `{}`. */
const JSON_MEDIA_TYPE = /^application\/([a-z.-]+\+)?json$/;

/** A JSON body's named media type: one the parser reads, so no unread body is admitted. */
function inputMediaTypeOf({ operation, mediaType, mismatch }: NamedMediaType): RestInputMediaType {
  const named = namedMediaType({ operation, mediaType, mismatch });

  if (!JSON_MEDIA_TYPE.test(named.mediaType)) {
    throw new Error(`REST ${operation} parses its body as JSON, and "${mediaType}" is not JSON`);
  }

  return named;
}

function bodyMethodOf(method: HttpMethod, path: string): Exclude<HttpMethod, "get" | "head"> {
  if (method === "get" || method === "head") {
    throw new Error(`REST ${method.toUpperCase()} ${path} cannot declare a JSON body`);
  }

  return method;
}

function assertPublicRouteConstraints({
  operation,
  state,
}: {
  operation: string;
  state: RouteState;
}): void {
  if (state.access?.kind !== "public") return;

  assertNoScopeInput({ operation, state });

  // Both ask a question about a tenant, and a public route resolves none.
  if (state.entitlement) {
    throw new Error(
      `REST ${operation} answers without a credential, so there is no tenant to ask whether it ` +
        `holds "${state.entitlement.entitlement}"`,
    );
  }

  if (state.idempotency) {
    throw new Error(
      `REST ${operation} answers without a credential, so there is no tenancy a caller's ` +
        "idempotency key is unique within",
    );
  }

  if (state.mintsCredential) {
    throw new Error(`REST ${operation} mints a credential, so it cannot answer with no caller`);
  }

  if (state.runsCode) {
    throw new Error(
      `REST ${operation} reaches the workflow runner, so it cannot answer with no caller`,
    );
  }
}

/** Only a deployment secret names no tenant, and its body is trusted as the bytes it signed. */
function assertSignedTenantDoor({
  operation,
  state,
  door,
}: {
  operation: string;
  state: RouteState;
  door: RestDoorCredential;
}): void {
  if (!state.signedTenant) {
    if (!state.signedKeyPeople) return;
    throw new Error(`REST ${operation} reads the people behind a signed key but no signed tenant`);
  }
  if (door !== "internal_secret") {
    throw new Error(
      `REST ${operation} reads a signed tenant, which only a deployment secret door may`,
    );
  }
  if (state.rawBody?.form !== "text") {
    throw new Error(
      `REST ${operation} reads a signed tenant and needs a raw text body to read it from`,
    );
  }
}

function assertRouteReady({
  method,
  path,
  operation,
  state,
}: {
  method: HttpMethod;
  path: string;
  operation: string;
  state: RouteState;
}): void {
  const permitted = state.permission ?? state.permissionBy;

  if (!permitted && !state.access) {
    throw new Error(`REST ${operation} must declare withPermission() or withAccess()`);
  }

  if (permitted && state.access) {
    throw new Error(`REST ${operation} declares both a permission and ${state.access.kind} access`);
  }

  assertPublicRouteConstraints({ operation, state });
  if (state.runsCode && state.access?.kind === "optional") {
    throw new Error(
      `REST ${operation} reaches the workflow runner, so it cannot answer with no caller`,
    );
  }
  assertAuditDeclared({ method, operation, state });
  assertConfirmationDeclared({ method, operation, state });
  assertSpendDeclared({ operation, state });

  if (state.answers && state.status !== void 0) {
    throw new Error(`REST ${operation} declares responds(), so its status is the answer's own`);
  }

  if (state.permissionTarget) assertPermissionTarget({ operation, state });

  for (const further of state.furtherPermissions ?? []) {
    assertPermissionTarget({ operation, state: { ...state, permissionTarget: further.target } });
  }

  if (state.permissionBy) {
    assertInputPermission({
      address: `REST ${operation}`,
      declared: state.permissionBy,
      schemas: [state.params, state.query, state.input].filter(
        (schema): schema is SourceSchema => schema !== void 0,
      ),
    });
  }

  assertAnyMethodAnswer({ operation, state });

  if (state.anyMethod && state.methods) {
    throw new Error(`REST ${operation} answers every method and also names some of them`);
  }

  assertMethodsCarryTheirBody({ operation, state });
  assertCacheableAnswer({ operation, state });
  assertEntitlementOrder({ operation, state });

  if (/:([A-Za-z0-9_]+)/.test(path) && !state.params) {
    throw new Error(`REST ${method.toUpperCase()} ${path} must declare withParams()`);
  }
}

/**
 * A plan asked before the permission is asked at the credential's own scope, so the route names
 * a permission asked there: not an access kind, an input choice, a path target or the platform.
 */
function assertEntitlementOrder({
  operation,
  state,
}: {
  operation: string;
  state: RouteState;
}): void {
  if (state.entitlement?.before !== "permission") return;

  const asked = state.permission ?? state.permissions;
  const elsewhere = state.permissionBy ?? state.permissionTarget ?? state.permissionPlatform;

  if (!asked || state.access || elsewhere) {
    throw new Error(
      `REST ${operation} asks its plan before the permission, so it must name a permission ` +
        "asked at the credential's own scope",
    );
  }
}

/**
 * A body is read once, so exactly one declaration describes it: a JSON schema,
 * the exact bytes, or the fields and files of a multipart form.
 */
function assertParsedBodyFree({
  operation,
  state,
}: {
  operation: string;
  state: RouteState;
}): void {
  if (!state.input && !state.rawBody && !state.multipart) return;

  throw new Error(`REST ${operation} declares its body twice; the body is read once`);
}

/** Only validated bytes are stored, so a route with no answer has none to store. */
function assertCacheableAnswer({
  operation,
  state,
}: {
  operation: string;
  state: RouteState;
}): void {
  if (!state.cache || state.output || state.answers) return;

  throw new Error(
    `REST ${operation} declares a cache and no answer of its own; only validated bytes are ` +
      "stored, and there are none to store",
  );
}

/** What a cached route says about its entries: a real life, and a written tag. */
function assertCachePolicy({
  operation,
  policy,
}: {
  operation: string;
  policy: RestCachePolicy;
}): void {
  if (!Number.isSafeInteger(policy.ttlSeconds) || policy.ttlSeconds <= 0) {
    throw new Error(`REST ${operation} declares a cache whose entries live no time at all`);
  }

  if (policy.tag.trim() === "") {
    throw new Error(`REST ${operation} declares a cache under no tag, so nothing can drop it`);
  }
}

/** The file parts a multipart route names: at least one, each of them written. */
function assertDeclaredFiles({
  operation,
  files,
}: {
  operation: string;
  files: RestMultipartFiles;
}): void {
  const names = Object.keys(files);

  if (names.length === 0) {
    throw new Error(`REST ${operation} reads a multipart body and names no file part in it`);
  }

  const blank = names.find((name) => name.trim() === "");

  if (blank !== undefined) {
    throw new Error(`REST ${operation} names a file part with a blank field name`);
  }
}

/**
 * A route that answers every method answers each of them differently, so no one
 * schema describes it: it forwards whatever it was handed.
 */
function assertAnyMethodAnswer({
  operation,
  state,
}: {
  operation: string;
  state: RouteState;
}): void {
  const forwards = state.rawResponse !== undefined || state.response?.kind === "forwarded";

  if (!state.anyMethod || forwards) return;

  throw new Error(
    `REST ${operation} answers every method, and no one schema describes what each of them ` +
      'answers with; it must declare withResponse("forwarded")',
  );
}

/** A route answers with a schema or with its own bytes, never with both. */
function assertSchemaAnswerFree({
  operation,
  state,
}: {
  operation: string;
  state: RouteState;
}): void {
  const schema = state.output ?? state.answers;

  if (!schema && !state.rawResponse && !state.response) return;

  throw new Error(`REST ${operation} declares its answer twice; a route answers one way`);
}

/**
 * What a declared kind must say for itself: the media types a published kind
 * names, and the reason a wire we do not own is written here at all.
 */
function assertResponseKind({
  operation,
  kind,
  produces,
  because,
}: {
  operation: string;
  kind: RestResponseKind;
  produces: readonly string[];
  because: string | undefined;
}): void {
  if (produces.some((mediaType) => mediaType.trim() === "")) {
    throw new Error(`REST ${operation} publishes a blank media type for its ${kind} answer`);
  }

  if (kind === "bytes" && produces.length === 0) {
    throw new Error(`REST ${operation} answers with bytes and names no media type it produces`);
  }

  if (kindNeedsReason(kind) && (because ?? "").trim() === "") {
    throw new Error(
      `REST ${operation} writes a ${kind} answer, which is a wire this framework does not own, ` +
        "and says no reason why",
    );
  }
}

/** The media types a raw answer publishes: at least one, each of them written. */
function assertProduces({
  operation,
  produces,
}: {
  operation: string;
  produces: readonly string[];
}): void {
  const named = produces.filter((mediaType) => mediaType.trim() !== "");

  if (named.length === produces.length && named.length > 0) return;

  throw new Error(`REST ${operation} writes its own body and names no media type it produces`);
}

/** Every method a declaration names: real, distinct, and its own among them. */
function assertDeclaredMethods({
  operation,
  method,
  methods,
}: {
  operation: string;
  method: HttpMethod;
  methods: readonly HttpMethod[];
}): void {
  if (methods.length === 0) {
    throw new Error(`REST ${operation} named no method to answer`);
  }

  if (new Set(methods).size !== methods.length) {
    throw new Error(`REST ${operation} names the same method twice`);
  }

  if (!methods.includes(method)) {
    throw new Error(
      `REST ${operation} answers ${methods.map((name) => name.toUpperCase()).join(", ")} and was ` +
        `declared as ${method.toUpperCase()}, which is not among them`,
    );
  }
}

/**
 * A body only reaches a method that carries one: naming GET or HEAD beside a
 * declared body would type a handler for a request that can never carry it, and
 * an any-method route cannot know which method arrived before it is parsed.
 */
function assertMethodsCarryTheirBody({
  operation,
  state,
}: {
  operation: string;
  state: RouteState;
}): void {
  if (!state.input && !state.rawBody && !state.multipart) return;

  if (state.anyMethod) {
    throw new Error(`REST ${operation} answers every method, and a body reaches only some of them`);
  }

  const bodyless = (state.methods ?? []).filter(isBodylessMethod);

  if (bodyless.length === 0) return;

  throw new Error(
    `REST ${operation} declares a body and answers ` +
      `${bodyless.map((name) => name.toUpperCase()).join(", ")}, which carries none`,
  );
}

function isBodylessMethod(method: HttpMethod): boolean {
  return method === "get" || method === "head";
}

/** The media type a raw body publishes when the route names none of its own. */
const DEFAULT_RAW_MEDIA_TYPE = {
  text: "text/plain",
  bytes: "application/octet-stream",
  stream: "application/octet-stream",
} as const satisfies Record<RestRawBodyForm, string>;

/**
 * A route checked at the scope its own path names has to parse that scope: the
 * parameter is a field of the route's own input, not a value the runtime could
 * find anywhere else.
 */
function assertPermissionTarget({
  operation,
  state,
}: {
  operation: string;
  state: Readonly<{
    params?: z.ZodObject;
    query?: z.ZodObject;
    input?: SourceSchema;
    rawBody?: RestRawBody;
    permissionTarget?: RestPermissionTarget;
    middleware?: readonly MiddlewareContext[];
  }>;
}): void {
  const target = state.permissionTarget!;
  const param = target.param;

  if (target.at === "header") {
    const declared = state.middleware?.some(
      (middleware) =>
        middleware.source === "headers" &&
        middleware.schema instanceof z.ZodObject &&
        sourceKeys(middleware.schema).includes(target.header),
    );

    if (!declared)
      throw new Error(
        `REST ${operation} checks header "${target.header}" without declaring it withHeaders()`,
      );

    return;
  }

  // A raw JSON body is validated against the location's own schema, after the door (§8).
  if (target.at === "body") {
    const field = target.field ?? param;

    if (state.rawBody?.form !== "text" || !sourceKeys(target.schema).includes(field))
      throw new Error(
        `REST ${operation} checks its permission at the body's "${field}" and needs a raw text ` +
          "body and a schema that parses that field",
      );

    return;
  }

  const declared = [state.params, state.query, state.input]
    .filter((schema): schema is SourceSchema => schema !== void 0)
    .flatMap((schema) => sourceKeys(schema));

  const field = target.field ?? param;

  if (!declared.includes(field)) {
    throw new Error(
      `REST ${operation} checks its permission at the scope "${param}" names, and declares no ` +
        `source that parses "${field}"`,
    );
  }
}

/**
 * The several answers a route declared: at least one, and one success - or the
 * two an upsert gives, which say only whether the resource was created, and so
 * must carry the very same body.
 */
function assertDeclaredAnswers({
  operation,
  answers,
}: {
  operation: string;
  answers: RestRouteAnswers;
}): void {
  const statuses = Object.keys(answers).map(Number);

  if (statuses.length === 0) {
    throw new Error(`REST ${operation} declared responds() with no answers`);
  }

  const servable = statuses.every(isServableStatus);

  if (!servable) {
    throw new Error(`REST ${operation} declared an answer outside 200–599`);
  }

  const successes = statuses.filter((status) => status < 300);

  if (successes.length === 0 || successes.length > 2) {
    throw new Error(`REST ${operation} must declare one or two 2xx answers in responds()`);
  }

  if (
    successes.length === 2 &&
    !successes.includes(204) &&
    answers[successes[0]!] !== answers[successes[1]!]
  ) {
    throw new Error(
      `REST ${operation} declares two successes carrying different bodies; two are for one ` +
        "answer whose status says only whether it created what it returned",
    );
  }
}

/** A status a handler may answer with: a real response class, not a redirect. */
function isServableStatus(status: number): boolean {
  return Number.isInteger(status) && status >= 200 && status <= 599;
}

/** The one 2xx of a `responds` map: what the route answers when it worked. */
function successAnswerOf(answers: RestRouteAnswers | undefined): OutputSchema | undefined {
  if (!answers) return undefined;

  for (const [status, schema] of Object.entries(answers)) {
    if (Number(status) < 300) return schema;
  }

  return undefined;
}

/**
 * A public route answers before any scope is resolved, so a scope field in its
 * own input would be a tenant the request names and nothing checks.
 */
function assertNoScopeInput({
  operation,
  state,
}: {
  operation: string;
  state: Readonly<{ params?: z.ZodObject; query?: z.ZodObject; input?: SourceSchema }>;
}): void {
  const declared = [state.params, state.query, state.input]
    .filter((schema): schema is SourceSchema => schema !== void 0)
    .flatMap((schema) => sourceKeys(schema));

  const named = SCOPE_INPUT_FIELDS.find((field) => declared.includes(field));

  if (named) {
    throw new Error(
      `REST ${operation} answers without a credential, so it cannot take "${named}" as input`,
    );
  }
}

/** Every permission a route can ask, in declared order; none for a route with an access kind. */
export function routePermissions(route: RestTransportRoute<unknown>): readonly AuthzPermission[] {
  if (route.access) return [];
  if (route.permissionBy) return permissionsOfChoice(route.permissionBy);

  return route.permissions ?? [permissionOf(route.permission)];
}

/** One permission, several together, or a choice from the input, as the route state holds them. */
function permissionParts({
  operation,
  declared,
  reach,
}: {
  operation: string;
  declared: AuthzPermission | readonly AuthzPermission[] | InputPermission;
  reach: RestPermissionReach["at"] | undefined;
}): Pick<RouteState, "permission" | "permissions" | "permissionBy"> {
  if (typeof declared === "string") return { permission: declared };

  if (isInputPermission(declared)) {
    // The key door asks a reach while it authenticates; a choice is asked after the body.
    if (reach) {
      throw new Error(`REST ${operation} chooses its permission from its input, so takes no reach`);
    }

    return { permissionBy: declared };
  }

  const permissions = permissionsTogether({ address: `REST ${operation}`, permissions: declared });

  return { permission: permissions[0], permissions };
}

/** The input a body contributes; an array is handed under the field it names, `{ [as]: array }`. */
function bodySourceOf({
  operation,
  declared,
  options,
}: {
  operation: string;
  declared: SourceSchema | z.ZodArray;
  options: Readonly<{ as?: string }> | undefined;
}): Readonly<{ schema: SourceSchema; arrayBody?: RestArrayBodyDeclared }> {
  if (!(declared instanceof z.ZodArray)) return { schema: declared };

  if (!options?.as) {
    throw new Error(`REST ${operation} declares an array body and names no field to hand it under`);
  }

  return {
    schema: z.object({ [options.as]: declared }),
    arrayBody: { as: options.as, schema: declared },
  };
}

export function permissionOf(permission: AuthzPermission | undefined): AuthzPermission {
  if (!permission) throw new Error("REST route must declare withPermission()");

  return permission;
}

/**
 * The names our own code can write on a span, composed from the installed module declarations
 * and the source (ADR-202). Each list is closed: a name built from an open value is left out.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { EventSourcing } from "@langwatch/eventing";
import {
  type BlobCleanupDeps,
  createBlobMaintenancePipeline,
  createProcessManagerMaintenancePipeline,
  type ProcessRetentionSweepDeps,
} from "@langwatch/eventing/server";
import { EventStoreMemory } from "@langwatch/eventing/testing";
import { memoryStores } from "@langwatch/process-stores";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";

import { describedRestApplication } from "../openapi-document.ts";
import { processModules } from "../process-modules.generated.ts";
import { bootApi } from "./api-installation.fixture.ts";
import {
  errorClassesOf,
  goSpanNamesOf,
  handledErrorCodesOf,
  readContractSources,
  readGoSources,
  readServerSources,
  serverSpanNamesOf,
} from "./trace-vocabulary-scan.fixture.ts";

export const REPOSITORY_ROOT = join(import.meta.dirname, "../../../..");
export const TRACE_VOCABULARY_PATH = join(
  REPOSITORY_ROOT,
  "modules/staff-access/process/src/features/traces/rules/trace-vocabulary.generated.json",
);
const UI_ROUTES_PATH = join(REPOSITORY_ROOT, "apps/ui/src/shell/route-patterns.generated.json");

export type TraceVocabulary = Readonly<{
  errorClasses: readonly string[];
  errorCodes: readonly string[];
  restRoutes: readonly string[];
  spanNames: readonly string[];
  trpcPaths: readonly string[];
  uiRoutes: readonly string[];
}>;

/** Runtime and library errors our dependencies throw. */
const LIBRARY_ERROR_CLASSES = [
  "APICallError",
  "APIConnectionError",
  "APIConnectionTimeoutError",
  "APIError",
  "AbortError",
  "AggregateError",
  "BetterAuthError",
  "ClickHouseError",
  "ClusterAllFailedError",
  "ConnectTimeoutError",
  "DOMException",
  "Error",
  "EvalError",
  "HTTPException",
  "HeadersTimeoutError",
  "MaxRetriesPerRequestError",
  "PrismaClientInitializationError",
  "PrismaClientKnownRequestError",
  "PrismaClientRustPanicError",
  "PrismaClientUnknownRequestError",
  "PrismaClientValidationError",
  "RangeError",
  "ReferenceError",
  "ReplyError",
  "SocketError",
  "StripeAPIError",
  "StripeCardError",
  "StripeConnectionError",
  "StripeInvalidRequestError",
  "StripeRateLimitError",
  "SyntaxError",
  "TRPCError",
  "TimeoutError",
  "TypeError",
  "URIError",
  "ZodError",
];

/** Codes the runtime, tRPC, Prisma, undici and ClickHouse put on an error. */
const LIBRARY_ERROR_CODES = [
  "159",
  "160",
  "202",
  "241",
  "252",
  "319",
  "394",
  "457",
  "47",
  "60",
  "62",
  "ABORT_ERR",
  "BAD_GATEWAY",
  "BAD_REQUEST",
  "CLIENT_CLOSED_REQUEST",
  "CONFLICT",
  "EAI_AGAIN",
  "ECONNABORTED",
  "ECONNREFUSED",
  "ECONNRESET",
  "EHOSTUNREACH",
  "ENOBUFS",
  "ENOENT",
  "ENOTFOUND",
  "EPIPE",
  "ERR_INVALID_ARG_TYPE",
  "ERR_INVALID_URL",
  "ERR_STREAM_PREMATURE_CLOSE",
  "ETIMEDOUT",
  "FORBIDDEN",
  "GATEWAY_TIMEOUT",
  "INTERNAL_SERVER_ERROR",
  "METHOD_NOT_SUPPORTED",
  "NOT_FOUND",
  "NOT_IMPLEMENTED",
  "P1001",
  "P1002",
  "P1008",
  "P1017",
  "P2002",
  "P2003",
  "P2010",
  "P2024",
  "P2025",
  "P2028",
  "P2034",
  "PARSE_ERROR",
  "PAYLOAD_TOO_LARGE",
  "PAYMENT_REQUIRED",
  "PRECONDITION_FAILED",
  "PRECONDITION_REQUIRED",
  "SERVICE_UNAVAILABLE",
  "TIMEOUT",
  "TOO_MANY_REQUESTS",
  "UNAUTHORIZED",
  "UND_ERR_ABORTED",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_SOCKET",
  "UNPROCESSABLE_CONTENT",
  "UNSUPPORTED_MEDIA_TYPE",
];

/** The instrumentations the browser, the Go clients and the Node process install. */
const INSTRUMENTATION_SPAN_NAMES = [
  "documentFetch",
  "documentLoad",
  "resourceFetch",
  ...["DELETE", "GET", "HEAD", "OPTIONS", "PATCH", "POST", "PUT"].map((verb) => `HTTP ${verb}`),
];

/** Doors the api answers outside every module's REST declaration. */
const HOST_ROUTES = [
  "GET /api/health",
  "GET /api/sse/*",
  "GET /api/trpc/*",
  "GET /healthz",
  "GET /metrics",
  "GET /readyz",
  "POST /api/trpc/*",
];

/** The catch-all answers no name, and the redirect's `@` is outside the entry alphabet. */
const UNLISTED_UI_ROUTES = new Set(["*", "/@project/*"]);

type RestDeclaration = Readonly<{ namespace: string; routes: readonly { method: string }[] }>;

const transports = () =>
  (processModules as readonly { transports?: readonly Record<string, unknown>[] }[]).flatMap(
    (module) => module.transports ?? [],
  );

/** A route as the api registers it, without the pattern a parameter is matched by. */
function restRoutes(): string[] {
  const described = describedRestApplication()
    .routes.filter(({ method }) => method !== "ALL")
    .map(({ method, path }) => `${method} ${path.replace(/(:\w+)\{[^}]*\}/g, "$1")}`);
  const raw = transports()
    .filter(({ protocol }) => protocol === "rawhttp")
    .flatMap(({ paths, prefixes }) => [
      ...(paths as readonly string[]),
      ...(prefixes as readonly string[]).map((prefix) => `${prefix}/*`),
    ])
    .map((path) => `ALL ${path}`);
  return [...described, ...raw, ...HOST_ROUTES];
}

/** `METHOD namespace`: what a REST family's request span is named. */
function restSpanNames(): string[] {
  return transports()
    .filter(({ protocol }) => protocol === "rest")
    .map(({ router }) => (router as () => RestDeclaration)())
    .flatMap(({ namespace, routes }) =>
      routes.map(({ method }) => `${method.toUpperCase()} ${namespace}`),
    );
}

/** The gateway's calls to the api, named after the path; one with a parameter is left out. */
function controlPlaneSpanNames(routes: readonly string[]): string[] {
  return routes
    .filter((route) => /^[A-Z]+ \/api\/internal\/gateway\/[^:*]+$/.test(route))
    .map((route) => `controlplane ${route}`);
}

function trpcPaths(): string[] {
  return transports()
    .filter(({ protocol }) => protocol === "trpc")
    .flatMap(({ namespace, contract }) =>
      Object.keys((contract as { members: object }).members).map(
        (name) => `${String(namespace)}.${name}`,
      ),
    );
}

/** Each process manager the worker hosts evolves, and dispatches the intents it declares. */
async function processSpanNames(): Promise<string[]> {
  const eventing = new EventSourcing({
    eventStore: EventStoreMemory.createForTesting(),
    participation: "consume",
    processStore: memoryStores().processStore,
    maintenance: () => [
      createBlobMaintenancePipeline({
        cleanup: createApiFixture<BlobCleanupDeps>({}, "blob sweep"),
      }),
      createProcessManagerMaintenancePipeline({
        retentionSweep: createApiFixture<ProcessRetentionSweepDeps>({}, "process retention sweep"),
      }),
    ],
  });
  const { runtime } = await bootApi({ eventing, role: "worker" });

  try {
    return eventing.definitions.flatMap(({ processManagers }) =>
      [...processManagers.values()].flatMap(({ config: { name, intents } }) => [
        `process ${name} evolve`,
        ...Object.keys(intents).map((intent) => `process ${name} dispatch ${intent}`),
      ]),
    );
  } finally {
    await runtime.stop();
  }
}

const ENTRY = /^[A-Za-z0-9 ._:/*{}?+-]+$/;

function closedList(entries: readonly string[]): string[] {
  const refused = entries.filter((entry) => !ENTRY.test(entry));
  if (refused.length > 0) {
    throw new Error(`the trace vocabulary refuses these entries: ${JSON.stringify(refused)}`);
  }

  return [...new Set(entries)].toSorted((one, other) => (one < other ? -1 : 1));
}

export async function composeTraceVocabulary(): Promise<TraceVocabulary> {
  const serverSources = readServerSources({ root: REPOSITORY_ROOT });
  const errorSources = [...serverSources, ...readContractSources({ root: REPOSITORY_ROOT })];
  const routes = restRoutes();
  const uiRoutes = JSON.parse(readFileSync(UI_ROUTES_PATH, "utf8")) as string[];

  return {
    errorClasses: closedList([
      ...LIBRARY_ERROR_CLASSES,
      ...errorClassesOf({ sources: errorSources }),
    ]),
    errorCodes: closedList([
      ...LIBRARY_ERROR_CODES,
      ...handledErrorCodesOf({ sources: serverSources }),
    ]),
    restRoutes: closedList(routes),
    spanNames: closedList([
      ...INSTRUMENTATION_SPAN_NAMES,
      ...controlPlaneSpanNames(routes),
      ...goSpanNamesOf({ sources: readGoSources({ root: REPOSITORY_ROOT }) }),
      ...(await processSpanNames()),
      ...restSpanNames(),
      ...serverSpanNamesOf({ sources: serverSources }),
    ]),
    trpcPaths: closedList(trpcPaths()),
    uiRoutes: closedList(uiRoutes.filter((route) => !UNLISTED_UI_ROUTES.has(route))),
  };
}

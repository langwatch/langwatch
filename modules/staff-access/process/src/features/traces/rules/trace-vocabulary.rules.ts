/**
 * The names our own code can write on a span, in closed lists (ADR-202, amendment 2026-12-01).
 * The generated lists come from the installed declarations and the source; the test that keeps
 * them current is apps/api/src/__tests__/trace-vocabulary-is-current.integration.test.ts.
 */
import { APP_ERROR_CODES } from "@langwatch/handled-error";

import VOCABULARY from "./trace-vocabulary.generated.json" with { type: "json" };

/** What the browser names its own spans (packages/react-rum, apps/ui/vite/boot-report.ts). */
const BROWSER_OPERATIONS = new Set([
  "boot",
  "browser.error",
  "documentLoad",
  "documentFetch",
  "resourceFetch",
  ...["GET", "POST", "PUT", "PATCH", "DELETE"].map((method) => `HTTP ${method}`),
]);

const SERVICES = new Set([
  "langwatch-app-browser",
  "langwatch-app",
  "langwatch-api",
  "langwatch-worker",
  "langwatch-workers",
  "langwatch-tasks",
  "langwatch-backend",
  "langwatch-scenario-child",
  "langwatch-service",
  "langwatch-nlp",
  "langwatch-nlpgo",
  "langwatch-gateway",
  "langwatch-aigateway",
  "langwatch-langyagent",
  "langwatch-langevals",
  ...["worker", "nlp", "nlpgo", "aigateway", "langyagent"].map(
    (role) => `langwatch-service-${role}`,
  ),
  ...["prod", "staging", "dev"].flatMap((environment) =>
    ["app", "worker", "nlp", "langevals"].map((role) => `langwatch-${environment}-${role}-svc`),
  ),
]);

const SPAN_NAMES = new Set(VOCABULARY.spanNames);
const TRPC_PATHS = new Set(VOCABULARY.trpcPaths);
const APP_CODES = new Set<string>(APP_ERROR_CODES);
const ERROR_NAMES = new Set([...VOCABULARY.errorCodes, ...VOCABULARY.errorClasses]);
const UI_ROUTES = new Set(VOCABULARY.uiRoutes);
const REST_ROUTES = new Set(
  VOCABULARY.restRoutes.map((route) => route.slice(route.indexOf(" ") + 1)),
);
const HTTP_STATUS = /^[1-5]\d\d$/;

/** The pages outside any project: a project whose slug is one of these has no path of its own. */
export const TOP_LEVEL_UI_SEGMENTS: ReadonlySet<string> = new Set(
  VOCABULARY.uiRoutes.flatMap((route) => {
    const [, first = ""] = route.split("/");
    return first.startsWith(":") ? [] : [first];
  }),
);

/** Which of our code a value is read from; the browser's is written by the page itself. */
export type TraceSource = "browser" | "server";

/** A registered error code, an error class of ours, or an HTTP status; never a message. */
export function asKnownErrorType({
  value,
  source = "server",
}: {
  value: string;
  source?: TraceSource | undefined;
}): string | undefined {
  const isKnown =
    APP_CODES.has(value) ||
    HTTP_STATUS.test(value) ||
    (source === "server" && ERROR_NAMES.has(value));
  return isKnown ? value : undefined;
}

export const asKnownService = (value: string): string | undefined =>
  SERVICES.has(value) ? value : undefined;

/** The services a pattern names. */
export const SERVICE_NAMES: readonly string[] = [...SERVICES].toSorted();

/** The route template a path or template stands for; undefined to withhold it. */
export function asKnownRoute({
  value,
  source = "server",
}: {
  value: string;
  source?: TraceSource | undefined;
}): string | undefined {
  if (UI_ROUTES.has(value)) return value;
  if (source === "browser") return undefined;
  if (REST_ROUTES.has(value)) return value;
  const isApi = value.startsWith("/api/");
  return pickTemplate({ path: value, index: isApi ? REST_INDEX : PAGE_INDEX });
}

const ROUTE_NAME = /^(\[?)(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)(\]?) (\/\S*)$/;
const NAVIGATION = /^navigation (\/\S*)$/;

/** A known operation, or a method or navigation over a known route; undefined to withhold it. */
export function asKnownSpanName({
  value,
  source,
}: {
  value: string;
  /** Left out, the name may be either source's, as in a query's literal. */
  source?: TraceSource | undefined;
}): string | undefined {
  if (source !== "server") {
    const page = NAVIGATION.exec(value)?.[1];
    if (BROWSER_OPERATIONS.has(value)) return value;
    if (page !== undefined && UI_ROUTES.has(page)) return value;
  }
  return source === "browser" ? undefined : asServerSpanName(value);
}

function asServerSpanName(value: string): string | undefined {
  if (SPAN_NAMES.has(value)) return value;
  const isTrpc = value.startsWith("trpc.");
  if (isTrpc && TRPC_PATHS.has(value.slice("trpc.".length))) return value;
  const [, opening, method, closing, path] = ROUTE_NAME.exec(value) ?? [];
  if (path === undefined || (opening === "[") !== (closing === "]")) return undefined;
  const route = asKnownRoute({ value: path });
  return route === undefined ? undefined : `${opening}${method}${closing} ${route}`;
}

type TemplateIndex = ReadonlyMap<string, readonly (readonly string[])[]>;

/** Templates by how many segments they have; one that ends in `*` is kept under `*`. */
function indexOf(templates: Iterable<string>): TemplateIndex {
  const index = new Map<string, string[][]>();
  for (const template of templates) {
    const segments = template.split("/").slice(1);
    const key = segments.at(-1) === "*" ? "*" : String(segments.length);
    index.set(key, [...(index.get(key) ?? []), segments]);
  }
  return index;
}

const REST_INDEX = indexOf(REST_ROUTES);
const PAGE_INDEX = indexOf([
  ...UI_ROUTES,
  ...[...REST_ROUTES].filter((route) => !route.startsWith("/api/")),
]);
const MAX_PATH_LENGTH = 2_000;

/** The template with the most literal segments that the path fits. */
function pickTemplate({ path, index }: { path: string; index: TemplateIndex }): string | undefined {
  if (!path.startsWith("/") || path.length > MAX_PATH_LENGTH) return undefined;
  const segments = path.split("/").slice(1);
  const fitting = [...(index.get(String(segments.length)) ?? []), ...(index.get("*") ?? [])]
    .filter((template) => fits({ template, segments }))
    .toSorted((a, b) => literalsOf(b) - literalsOf(a));
  return fitting[0] === undefined ? undefined : `/${fitting[0].join("/")}`;
}

const isParameter = (segment: string): boolean => segment.startsWith(":");

const literalsOf = (template: readonly string[]): number =>
  template.filter((segment) => segment !== "*" && !isParameter(segment)).length;

function fits({
  template,
  segments,
}: {
  template: readonly string[];
  segments: readonly string[];
}): boolean {
  const isOpen = template.at(-1) === "*";
  if (isOpen && segments.length < template.length) return false;
  return (isOpen ? template.slice(0, -1) : template).every((part, at) => {
    const segment = segments[at] ?? "";
    return isParameter(part) ? segment !== "" : part === segment;
  });
}

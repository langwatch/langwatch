/** Reads the span names and error classes our own server source writes as literals. */
import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** Server TypeScript; a browser package or a development tool writes no server span. */
const SERVER_SOURCES = [
  "packages/*/src/**/*.ts",
  "enterprise/packages/*/src/**/*.ts",
  "modules/*/process/src/**/*.ts",
  "enterprise/modules/*/process/src/**/*.ts",
  "apps/{api,worker,scenario-child}/src/**/*.ts",
];

/** Error classes a module throws across its boundary are declared in its contract. */
const CONTRACT_SOURCES = [
  "modules/*/contract/src/**/*.ts",
  "enterprise/modules/*/contract/src/**/*.ts",
];

const EXCLUDED_SOURCE =
  /(?:\/__tests__\/|\/tests?\/|\/testing\/|\/dist\/|\/browser\/|\/testing[\w-]*\.ts$|\.(?:test|spec|bench|stories|fixture|d)\.ts$|^packages\/(?:architecture-enforcer|browser|browser-host|browser-types|design-system|design-system-internal|error-views|oxlint-rules|sim-console|test-harness|vitest-config)\/)/;

/** Our Go services; spans written into a customer's own trace are not ours. */
const GO_SOURCES = [
  "services/{aigateway,nlpgo,langyagent}/**/*.go",
  "pkg/{httpmiddleware,lifecycle,otelsetup}/**/*.go",
];
const EXCLUDED_GO = /(?:_test\.go$|\/third_party\/|\/otelrelay\/|\/customertracebridge\/)/;

export type SourceFile = Readonly<{ path: string; text: string }>;

function readSources({
  root,
  globs,
  excluded,
}: {
  root: string;
  globs: readonly string[];
  excluded: RegExp;
}): SourceFile[] {
  return globSync([...globs], { cwd: root })
    .filter((path) => !excluded.test(path))
    .map((path) => ({ path, text: readFileSync(join(root, path), "utf8") }));
}

export function readServerSources({ root }: { root: string }): SourceFile[] {
  return readSources({ root, globs: SERVER_SOURCES, excluded: EXCLUDED_SOURCE });
}

export function readContractSources({ root }: { root: string }): SourceFile[] {
  return readSources({ root, globs: CONTRACT_SOURCES, excluded: EXCLUDED_SOURCE });
}

export function readGoSources({ root }: { root: string }): SourceFile[] {
  return readSources({ root, globs: GO_SOURCES, excluded: EXCLUDED_GO });
}

const CLOSING = new Set([")", "]", "}"]);

/** The first argument's source text; `text` starts just past the call's opening bracket. */
function firstArgumentOf(text: string): string {
  let depth = 0;
  let quote: string | undefined;

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]!;

    if (quote !== undefined) {
      if (character === "\\") index += 1;
      else if (character === quote) quote = undefined;
    } else if ('"`'.includes(character)) {
      quote = character;
    } else if ("([{".includes(character)) {
      depth += 1;
    } else if (depth === 0 && (character === "," || CLOSING.has(character))) {
      return text.slice(0, index).trim();
    } else if (CLOSING.has(character)) {
      depth -= 1;
    }
  }

  return "";
}

/** The literals an expression can be: itself, both ternary arms, or a constant of its file. */
function literalsOf({ expression, text }: { expression: string; text: string }): string[] {
  const literal = /^"([^"\\]*)"$/.exec(expression)?.[1];
  if (literal !== undefined) return [literal];

  const arms = /\?\s*"([^"\\]*)"\s*:\s*"([^"\\]*)"$/.exec(expression);
  if (arms) return [arms[1]!, arms[2]!];

  if (!/^\w+$/.test(expression)) return [];

  const constant = new RegExp(`\\bconst ${expression} = "([^"\\\\]*)"`).exec(text)?.[1];
  return constant === undefined ? [] : [constant];
}

const SPAN_CALL = /\b(?:startSpan|startActiveSpan|withActiveSpan)(?:<[^>()]*>)?\(/g;
const NAMED_SPAN = /\bspanName\s*[:=]\s*"([^"\\]*)"/g;

/** `[POST] /api/...` is a method over a route, which the route list already holds. */
const BRACKETED_ROUTE = /^\[[A-Z]+\] \//;

function literalSpanNamesOf({ text }: SourceFile): string[] {
  const called = [...text.matchAll(SPAN_CALL)].flatMap(({ index, 0: call }) =>
    literalsOf({ expression: firstArgumentOf(text.slice(index + call.length)), text }),
  );
  const named = [...text.matchAll(NAMED_SPAN)].map(([, name]) => name!);
  return [...called, ...named].filter((name) => !BRACKETED_ROUTE.test(name));
}

/** Instance methods of a class, as the formatter lays them out. Accessors are not wrapped. */
function methodsOf({ className, sources }: { className: string; sources: readonly SourceFile[] }) {
  const declaration = new RegExp(`^(?:export )?class ${className}\\b[^\\n]*[\\s\\S]*?^}`, "m");
  const bodies = sources.flatMap(({ text }) => declaration.exec(text)?.[0] ?? []);
  const method =
    /^ {2}(?:(?:public|protected|private|override) )*(?:async )?\*?([a-z]\w*)(?:<[^\n]*?>)?\(/gm;
  return bodies.flatMap((body) =>
    [...body.matchAll(method)].map(([, name]) => name!).filter((name) => name !== "constructor"),
  );
}

/** `traced(instance, "ClassName")` names a span after every method of the class. */
function tracedSpanNamesOf({ sources }: { sources: readonly SourceFile[] }): string[] {
  const classNames = sources.flatMap(({ text }) =>
    [...text.matchAll(/\btraced\([^;]*?,\s*"(\w+)",?\s*\)/g)].map(([, name]) => name!),
  );
  return classNames.flatMap((className) =>
    methodsOf({ className, sources }).map((method) => `${className}.${method}`),
  );
}

/** The event stores name a span after their own class and the operation. */
function eventStoreSpanNamesOf({ sources }: { sources: readonly SourceFile[] }): string[] {
  const base = sources.find(({ path }) => path.endsWith("/stores/abstractEventStore.ts"));
  if (!base) throw new Error("packages/eventing/src/stores/abstractEventStore.ts has moved");

  const operations = [
    ...base.text.matchAll(/\$\{this\.constructor\.name\}\.([a-z]\w+)`/g),
    ...base.text.matchAll(/\boperation: "(\w+)"/g),
  ].map(([, name]) => name!);
  const instrumented = sources.filter(({ text }) => text.includes(".withActiveSpan("));
  const stores = instrumented.flatMap(({ text }) =>
    [...text.matchAll(/^export class (\w+)<[\s\S]{0,200}?> extends AbstractEventStore\b/gm)].map(
      ([, name]) => name!,
    ),
  );
  return stores.flatMap((store) => operations.map((operation) => `${store}.${operation}`));
}

/** The AWS instrumentation names an S3 call after its command. */
function s3SpanNamesOf({ sources }: { sources: readonly SourceFile[] }): string[] {
  const imports = sources.flatMap(({ text }) =>
    [...text.matchAll(/import \{([^}]*)\} from "@aws-sdk\/client-s3"/g)].map(([, names]) => names!),
  );
  return imports.flatMap((names) =>
    [...names.matchAll(/\b([A-Z]\w+)Command\b/g)].map(([, command]) => `S3.${command}`),
  );
}

/** Every queue is named in braces and its one job is called `queue`. */
function groupQueueSpanNamesOf({ sources }: { sources: readonly SourceFile[] }): string[] {
  return sources.flatMap(({ text }) =>
    [...text.matchAll(/\.queueName \?\? "([\w/-]+)"/g)].map(([, name]) => `{${name}}/queue`),
  );
}

export function serverSpanNamesOf({ sources }: { sources: readonly SourceFile[] }): string[] {
  return [
    ...sources.flatMap(literalSpanNamesOf),
    ...tracedSpanNamesOf({ sources }),
    ...eventStoreSpanNamesOf({ sources }),
    ...s3SpanNamesOf({ sources }),
    ...groupQueueSpanNamesOf({ sources }),
  ];
}

/** A name a Go service writes as a literal; a workflow, node or model name never is one. */
function goLiteralSpanNamesOf({ text }: SourceFile): string[] {
  const started = text.matchAll(/\.Start(?:Phase)?\((?:\w*[cC]tx|r\.Context\(\)), "([^"]+)"[,)]/g);
  const constants = text.matchAll(/\b\w*[sS]panName\s*=\s*"([^"]+)"/g);
  const naming = text.matchAll(/^func \w*[sS]panName\w*\([\s\S]*?^}/gm);
  const returned = [...naming].flatMap(([body]) => [...body.matchAll(/return "([^"]+)"/g)]);
  return [...started, ...constants, ...returned].map(([, name]) => name!);
}

/** The langyagent names its request spans after its routes, which hold no parameter. */
function goRouteSpanNamesOf({ sources }: { sources: readonly SourceFile[] }): string[] {
  const routers = sources.filter(({ text }) => text.includes("httpmiddleware.Tracing("));
  const intents = sources.flatMap(({ text }) =>
    [...text.matchAll(/\bworkerIntent\w+\s*=\s*"(\w+)"/g)].map(([, intent]) => intent!),
  );
  return routers.flatMap(({ text }) =>
    [...text.matchAll(/mux\.Handle(?:Func)?\("([A-Z]+ \/[\w/]*)"( ?\+ ?intent)?/g)].flatMap(
      ([, route, isIntent]) => (isIntent ? intents.map((intent) => route + intent) : [route!]),
    ),
  );
}

export function goSpanNamesOf({ sources }: { sources: readonly SourceFile[] }): string[] {
  return [...sources.flatMap(goLiteralSpanNamesOf), ...goRouteSpanNamesOf({ sources })];
}

const ERROR_CLASS =
  /^\s*(?:export )?(?:default )?(?:abstract )?class (\w+)(?:<[^{]*?>)?(?: extends (\w+))?[^{]*\{/gm;
const IS_ERROR = /(?:Error|Exception)$/;

/** Classes named as errors, and the name a subclass of one gives itself. */
export function errorClassesOf({ sources }: { sources: readonly SourceFile[] }): string[] {
  return sources.flatMap(({ text }) =>
    [...text.matchAll(ERROR_CLASS)].flatMap(([, name, parent]) => {
      if (IS_ERROR.test(name!)) return [name!];
      const isOwnName = text.includes(`this.name = "${name}"`);
      return isOwnName && parent !== undefined && IS_ERROR.test(parent) ? [name!] : [];
    }),
  );
}

/** The codes `@langwatch/handled-error` lists; a recorded exception's type is its code. */
export function handledErrorCodesOf({ sources }: { sources: readonly SourceFile[] }): string[] {
  const lists = [
    { path: "packages/handled-error/src/app-codes.ts", entry: /^ {2}"([\w.-]+)",$/gm },
    { path: "packages/handled-error/src/codes.generated.ts", entry: /^ {2}(\w+): \{ service/gm },
  ];
  return lists.flatMap(({ path, entry }) => {
    const text = sources.find((source) => source.path === path)?.text ?? "";
    const codes = [...text.matchAll(entry)].map(([, code]) => code!);
    if (codes.length === 0) throw new Error(`${path} lists no error code where one was read`);
    return codes;
  });
}

import type { IncomingMessage, ServerResponse } from "node:http";

import { getRequestListener } from "@hono/node-server";
import {
  UNMATCHED_ROUTE,
  recordHttpServerRequest,
  routeTemplateOf,
} from "@langwatch/observability/metrics";
import { Hono } from "hono";

import { canonicalOtlpRequest } from "../rest/otlp-path-alias.ts";

export type HttpHandler = (request: Request) => Response | Promise<Response>;
export type NodeHandler = (
  request: IncomingMessage,
  response: ServerResponse,
) => void | Promise<void>;
export type HttpExchange = Readonly<{
  request: Request;
  socketAddress: string | undefined;
  headers: Headers;
}>;
/** A preamble policy; one that returns a response answers the request before any route. */
export type HttpMiddleware = Readonly<{ handle(exchange: HttpExchange): void | Response }>;
export type HttpReporter = Readonly<{ error(context: object, message: string): void }>;
export type HttpFailureAnswer = (failure: unknown) => Response;
export type HttpTarget = Readonly<{
  fetch: HttpHandler;
  onFailure?: HttpFailureAnswer;
}>;
type Route = { prefix: string; exact: boolean; target: HttpTarget };

/** Registers the most specific prefix first; targets retain the original request URL. */
export class HttpMux {
  static create(options: { reporter?: HttpReporter } = {}): HttpMux {
    return new HttpMux(options.reporter);
  }

  readonly #middleware: HttpMiddleware[] = [];
  readonly #routes: Route[] = [];
  #router: Hono | undefined;
  readonly #reporter: HttpReporter | undefined;

  private constructor(reporter: HttpReporter | undefined) {
    this.#reporter = reporter;
  }

  use(middleware: HttpMiddleware): this {
    this.#assertMutable();
    this.#middleware.push(middleware);

    return this;
  }

  route(
    prefix: string,
    target: HttpTarget | HttpHandler,
    options: { onFailure?: HttpFailureAnswer; exact?: boolean } = {},
  ): this {
    this.#assertMutable();

    if (!/^\/(?:[^/?#]+(?:\/[^/?#]+)*)?$/.test(prefix)) {
      throw new Error(`Invalid HTTP route prefix "${prefix}".`);
    }

    if (this.#routes.some((route) => route.prefix === prefix)) {
      throw new Error(`Two routes claim "${prefix}".`);
    }

    let resolved: HttpTarget;

    if (typeof target === "function") resolved = { fetch: target };
    else resolved = target;

    const onFailure = options.onFailure ?? resolved.onFailure;

    this.#routes.push({
      prefix,
      exact: options.exact === true,
      target: { fetch: (request) => resolved.fetch(request), onFailure },
    });

    return this;
  }

  fetch = async (received: Request, socketAddress?: string): Promise<Response> => {
    const startedAt = performance.now();
    const { request, response } = await this.#answer(received, socketAddress);
    // Labelled by the template an inner router matched, else the mount prefix:
    // both are bounded by the code, unlike the path the caller chose.
    recordHttpServerRequest({
      method: request.method,
      route: routeTemplateOf(request) ?? this.#routeFor(request)?.prefix ?? UNMATCHED_ROUTE,
      status: response.status,
      durationSeconds: (performance.now() - startedAt) / 1000,
    });
    return response;
  };

  #answer = async (
    received: Request,
    socketAddress?: string,
  ): Promise<{ request: Request; response: Response }> => {
    // Root-level exporter paths (`/v1/traces`) reach the API only once rewritten, as on main.
    const request = canonicalOtlpRequest(received);
    const router = this.#compile();
    const exchange: HttpExchange = { request, socketAddress, headers: new Headers() };
    const preamble = runPreamble({ middleware: this.#middleware, exchange });

    let response: Response;

    try {
      if (preamble.failed) response = this.#answerFailure(preamble.failure, request);
      else if (preamble.answered) response = preamble.answered;
      else response = await router.fetch(request);
    } catch (error) {
      response = this.#answerFailure(error, request);
    }

    const headers = new Headers(response.headers);

    exchange.headers.forEach((value, name) => {
      if (!headers.has(name)) headers.set(name, value);
    });

    let body = response.body;

    if (request.method === "HEAD") {
      await body?.cancel();
      body = null;
    }

    return {
      request,
      response: new Response(body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      }),
    };
  };

  get handler(): NodeHandler {
    this.#compile();

    return getRequestListener(
      (request, environment) => this.fetch(request, environment.incoming.socket.remoteAddress),
      { overrideGlobalObjects: false },
    );
  }

  #compile(): Hono {
    if (this.#router) return this.#router;

    const router = new Hono();
    this.#routes.sort((left, right) => right.prefix.length - left.prefix.length);

    for (const { prefix, exact, target } of this.#routes) {
      const paths = pathsOf(prefix, exact);
      for (const route of paths) router.all(route, (context) => target.fetch(context.req.raw));
    }

    router.onError((failure, context) => this.#answerFailure(failure, context.req.raw));
    this.#router = router;

    return router;
  }

  #answerFailure(failure: unknown, request: Request): Response {
    const pathname = new URL(request.url).pathname;
    const route = this.#routeFor(request);

    try {
      this.#reporter?.error({ error: failure, path: pathname }, "a request was not answered");

      return route?.target.onFailure?.(failure) ?? new Response(null, { status: 500 });
    } catch {
      return new Response(null, { status: 500 });
    }
  }

  /** The mount a request's path falls under; routes are sorted most specific first. */
  #routeFor(request: Request): Route | undefined {
    const pathname = new URL(request.url).pathname;

    return this.#routes.find(({ prefix, exact }) =>
      exact
        ? pathname === prefix || pathname === `${prefix}/`
        : prefix === "/" || pathname === prefix || pathname.startsWith(`${prefix}/`),
    );
  }

  #assertMutable(): void {
    if (this.#router) throw new Error("HTTP routes and middleware are sealed once serving starts.");
  }
}

/** An exact route answers its path and that path with one trailing slash, nothing beneath it. */
function pathsOf(prefix: string, exact: boolean): string[] {
  if (exact) return prefix === "/" ? ["/"] : [prefix, `${prefix}/`];

  return prefix === "/" ? ["*"] : [prefix, `${prefix}/*`];
}

/**
 * Every preamble policy, in order: all of them run, so an earlier failure or answer cannot omit
 * the security floor. The first failure, else the first answer, decides the request.
 */
function runPreamble({
  middleware,
  exchange,
}: {
  middleware: readonly HttpMiddleware[];
  exchange: HttpExchange;
}): { failed: boolean; failure: unknown; answered: Response | undefined } {
  let failure: unknown;
  let failed = false;
  let answered: Response | undefined;

  for (const policy of middleware) {
    try {
      const answer = policy.handle(exchange);
      if (answer instanceof Response && answered === undefined) answered = answer;
    } catch (error) {
      if (!failed) failure = error;
      failed = true;
    }
  }

  return { failed, failure, answered };
}

/**
 * What a Models screen is mounted in for a test: the gateway host, release flags, and the real
 * tRPC client and React Query over a fetch that answers each procedure from the test.
 */
import { UiHostServiceProvider } from "@langwatch/browser-host/capabilities";
import { UiFlagsService } from "@langwatch/browser-host/feature-flag";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { httpLink } from "@trpc/client";
import type { ReactElement } from "react";

import { gatewayApi } from "../../../../behavior/gateway-api.ts";
import {
  type FakeGatewayHost,
  fakeGatewayHost,
  renderWithGatewayHost,
} from "../../../../testing.tsx";

const ENDPOINT = "http://ui.test/api/trpc";

/** One procedure call the fetch received, with its input as the client sent it. */
export type ProcedureCall = { path: string; input: unknown };

/** What answers a procedure: its data, or a thrown error for a failed call. */
export type ProcedureAnswer = (call: ProcedureCall) => unknown;

function inputOf(url: URL): unknown {
  const raw = url.searchParams.get("input");
  return raw === null ? undefined : JSON.parse(raw);
}

function answeringFetch({
  answer,
  calls,
}: {
  answer: ProcedureAnswer;
  calls: ProcedureCall[];
}): typeof globalThis.fetch {
  return async (request) => {
    const url = new URL(request instanceof Request ? request.url : String(request));
    const path = decodeURIComponent(url.pathname.slice(new URL(ENDPOINT).pathname.length + 1));
    const call = { path, input: inputOf(url) };
    calls.push(call);
    try {
      const data = await answer(call);
      return new Response(JSON.stringify({ result: { data } }), {
        headers: { "content-type": "application/json" },
      });
    } catch {
      return new Response(
        JSON.stringify({
          error: { message: "failed", code: -32603, data: { code: "INTERNAL_SERVER_ERROR" } },
        }),
        { status: 500, headers: { "content-type": "application/json" } },
      );
    }
  };
}

export type RenderedModelsScreen = ReturnType<typeof renderWithGatewayHost> & {
  host: FakeGatewayHost;
  calls: ProcedureCall[];
  queryClient: QueryClient;
};

/** Mounts a Models screen. A flag not named is still loading; a procedure not answered fails. */
export function renderModelsScreen({
  screen,
  answer,
  flags = {},
  host = fakeGatewayHost({ permissions: ["gatewayUsage:view"] }),
}: {
  screen: ReactElement;
  answer: ProcedureAnswer;
  flags?: Readonly<Record<string, boolean | undefined>>;
  host?: FakeGatewayHost;
}): RenderedModelsScreen {
  const calls: ProcedureCall[] = [];
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const client = gatewayApi.createClient({
    links: [httpLink({ url: ENDPOINT, fetch: answeringFetch({ answer, calls }) })],
  });
  const services = new Map([
    [UiFlagsService.name, { flag: ({ name }: { name: string }) => flags[name] }],
  ]);
  const rendered = renderWithGatewayHost(
    <UiHostServiceProvider value={services}>
      <gatewayApi.Provider client={client} queryClient={queryClient}>
        <QueryClientProvider client={queryClient}>{screen}</QueryClientProvider>
      </gatewayApi.Provider>
    </UiHostServiceProvider>,
    { host },
  );
  return Object.assign(rendered, { host, calls, queryClient });
}

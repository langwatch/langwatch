/**
 * What a Models screen is mounted in for a test: the gateway host, release flags, and the real
 * tRPC client and React Query over the browser's test transport, which answers each procedure
 * from the test.
 */
import { UiHostServiceProvider } from "@langwatch/browser-host/capabilities";
import { UiFlagsService } from "@langwatch/browser-host/feature-flag";
import { createUiQueryClient } from "@langwatch/browser/query-client";
import { answeringUiTransport, UiProcedureRefusal } from "@langwatch/browser/testing-transport";
import type { ReactElement } from "react";

import { gatewayApi } from "../../../../behavior/gateway-api.ts";
import {
  type FakeGatewayHost,
  fakeGatewayHost,
  renderWithGatewayHost,
} from "../../../../testing.tsx";

/** One procedure call the transport received, with its input as the client sent it. */
export type ProcedureCall = { path: string; input: unknown };

/** What answers a procedure: its data, or a thrown error for a failed call. */
export type ProcedureAnswer = (call: ProcedureCall) => unknown;

export type RenderedModelsScreen = ReturnType<typeof renderWithGatewayHost> & {
  host: FakeGatewayHost;
  calls: ProcedureCall[];
  queryClient: ReturnType<typeof createUiQueryClient>;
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
  const queryClient = createUiQueryClient({ onMutationError: () => void 0 });
  // A failed read stays failed at once, so a test does not wait out the retries.
  queryClient.setDefaultOptions({
    queries: { ...queryClient.getDefaultOptions().queries, retry: false },
  });
  const transport = answeringUiTransport(async (call) => {
    calls.push(call);
    try {
      return await answer(call);
    } catch (error) {
      // A refusal the test raised keeps its code, so a missing grant reads as one.
      if (error instanceof UiProcedureRefusal) throw error;
      throw new UiProcedureRefusal("INTERNAL_SERVER_ERROR", 500);
    }
  });
  const services = new Map([
    [UiFlagsService.name, { flag: ({ name }: { name: string }) => flags[name] }],
  ]);
  const rendered = renderWithGatewayHost(
    <UiHostServiceProvider value={services}>
      <gatewayApi.Provider client={transport} queryClient={queryClient}>
        {screen}
      </gatewayApi.Provider>
    </UiHostServiceProvider>,
    { host },
  );
  return Object.assign(rendered, { host, calls, queryClient });
}

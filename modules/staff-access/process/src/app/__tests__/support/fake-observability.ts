/**
 * A local HTTP stand-in for Prometheus: it records every request and answers with
 * whatever the test sets, so the HTTP channels run for real with no container.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export type FakeRequest = Readonly<{
  path: string;
  query: URLSearchParams;
  authorization: string | undefined;
}>;

type Answer = (request: FakeRequest, response: ServerResponse) => void;

export type FakeStore = Readonly<{
  origin: string;
  requests: FakeRequest[];
  answerWith: (answer: Answer) => void;
  close: () => Promise<void>;
}>;

/** Answers JSON with a 200. */
export const json =
  (body: unknown, status = 200): Answer =>
  (_request, response) => {
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(body));
  };

export async function startFakeStore(): Promise<FakeStore> {
  const requests: FakeRequest[] = [];
  let answer: Answer = json({});
  const server = createServer((incoming: IncomingMessage, response: ServerResponse) => {
    const url = new URL(incoming.url ?? "/", "http://fake.test");
    const request = {
      path: url.pathname,
      query: url.searchParams,
      authorization: incoming.headers.authorization,
    };
    requests.push(request);
    answer(request, response);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    requests,
    answerWith: (next) => {
      answer = next;
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/** A query_range answer of `series`, each a label set and `[unix seconds, value]` points. */
export function matrixOf(
  series: readonly { metric: Record<string, string>; values: [number, string][] }[],
): unknown {
  return { status: "success", data: { resultType: "matrix", result: series } };
}

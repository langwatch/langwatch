/**
 * A local HTTP stand-in for Grafana and Prometheus: it records every request and answers with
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

/** A ruler answer for `rules`, grouped by folder and group, with the fields never answered. */
export function rulerOf(
  rules: readonly {
    uid: string;
    title: string;
    folder: string;
    group: string;
    isPaused?: boolean;
    updated?: string;
  }[],
): Record<string, unknown> {
  const folders: Record<string, { name: string; interval: string; rules: unknown[] }[]> = {};
  for (const rule of rules) {
    const groups = (folders[rule.folder] ??= []);
    let group = groups.find((one) => one.name === rule.group);
    if (!group) {
      group = { name: rule.group, interval: "1m", rules: [] };
      groups.push(group);
    }
    group.rules.push({
      expr: "",
      for: "5m",
      labels: { team: "secret-team-label" },
      annotations: { summary: "annotation-text-never-answered" },
      grafana_alert: {
        uid: rule.uid,
        title: rule.title,
        condition: "C",
        data: [{ refId: "A", model: { expr: "sum(rate(never_answered_query[5m]))" } }],
        updated: rule.updated ?? "2026-11-30T12:00:00Z",
        namespace_uid: "folder-uid",
        rule_group: rule.group,
        is_paused: rule.isPaused ?? false,
        notification_settings: { receiver: "contact-point-never-answered" },
      },
    });
  }
  return folders;
}

/** A query_range answer of `series`, each a label set and `[unix seconds, value]` points. */
export function matrixOf(
  series: readonly { metric: Record<string, string>; values: [number, string][] }[],
): unknown {
  return { status: "success", data: { resultType: "matrix", result: series } };
}

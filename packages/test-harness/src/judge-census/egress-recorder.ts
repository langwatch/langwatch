/**
 * An HTTP CONNECT proxy on loopback that records every host a child process dials, then tunnels
 * the bytes unread. Point the AI gateway's debug outbound proxy (`LW_GATEWAY_OUTBOUND_PROXY`) and
 * `HTTPS_PROXY` at it to list the hosts and regions a judge call reached.
 */
import { connect, createServer, type Socket } from "node:net";

import { nowEpochMs } from "@langwatch/time";

/** One tunnel the child opened: the host and port it named, and when the upstream connected. */
export type EgressConnection = { host: string; port: number; at: number };

export type EgressRecorder = {
  /** `http://127.0.0.1:<port>`, for the child's proxy setting. */
  url: string;
  readonly connections: readonly EgressConnection[];
  /** The tunnels opened at or after `mark` (epoch milliseconds), for one call's share. */
  since: (mark: number) => EgressConnection[];
  stop: () => Promise<void>;
};

const MAX_HEAD_BYTES = 8_192;

/** The CONNECT target a request head names, or undefined for anything that is not CONNECT. */
function connectTargetOf(head: string): { host: string; port: number } | undefined {
  const [method, target] = head.split(" ");
  const [host, port] = (target ?? "").split(":");
  if (method !== "CONNECT" || !host) return undefined;
  return { host, port: Number(port ?? "443") };
}

/** Opens the tunnel a parsed head asked for and pipes both ways. */
function tunnel({
  client,
  target,
  rest,
  sockets,
  onOpen,
}: {
  client: Socket;
  target: { host: string; port: number };
  rest: Buffer;
  sockets: Set<Socket>;
  onOpen: () => void;
}): void {
  const upstream = connect(target, () => {
    onOpen();
    client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    if (rest.length > 0) upstream.write(rest);
    client.pipe(upstream).pipe(client);
  });
  sockets.add(upstream);
  upstream.on("close", () => sockets.delete(upstream));
  upstream.on("error", () => client.destroy());
}

/** Starts the recorder on a free loopback port. */
export async function startEgressRecorder(): Promise<EgressRecorder> {
  const connections: EgressConnection[] = [];
  const sockets = new Set<Socket>();
  const server = createServer((client) => {
    sockets.add(client);
    client.on("close", () => sockets.delete(client));
    client.on("error", () => client.destroy());
    let head = Buffer.alloc(0);
    const onData = (chunk: Buffer) => {
      head = Buffer.concat([head, chunk]);
      const end = head.indexOf("\r\n\r\n");
      if (end < 0) {
        if (head.length > MAX_HEAD_BYTES) client.destroy();
        return;
      }
      client.off("data", onData);
      const target = connectTargetOf(head.subarray(0, end).toString("latin1"));
      if (!target) {
        client.end("HTTP/1.1 405 Method Not Allowed\r\n\r\n");
        return;
      }
      // Recorded once the upstream socket is open, so a failed dial is never listed as reached.
      const onOpen = () => connections.push({ ...target, at: nowEpochMs() });
      tunnel({ client, target, rest: head.subarray(end + 4), sockets, onOpen });
    };
    client.on("data", onData);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}`,
    connections,
    since: (mark) => connections.filter((connection) => connection.at >= mark),
    stop: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/** The AWS or Google region a provider host names, or undefined where the host names none. */
export function regionOfHost(host: string): string | undefined {
  const aws = /\.([a-z]{2}(?:-gov)?-[a-z]+-\d)\.amazonaws\.com$/.exec(host);
  if (aws) return aws[1];
  const google = /^(?:[a-z0-9-]+\.)?([a-z]+-[a-z]+\d)(?:\.rep)?\.googleapis\.com$/.exec(host);
  return google?.[1];
}

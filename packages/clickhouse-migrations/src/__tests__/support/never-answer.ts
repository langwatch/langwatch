import type { ClickHouseClient } from "@clickhouse/client";
import { vi } from "vitest";

/** Lets the next statement that begins so hang for good; the ones after it are sent. */
export function neverAnswer({
  client,
  begins,
}: {
  client: ClickHouseClient;
  begins: string;
}): void {
  const send = client.command.bind(client);
  const spy = vi.spyOn(client, "command").mockImplementation((command) => {
    if (!command.query.startsWith(begins)) return send(command);
    spy.mockRestore();
    return new Promise(() => undefined);
  });
}

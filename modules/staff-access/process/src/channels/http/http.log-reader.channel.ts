import { readFile } from "node:fs/promises";

import {
  STAFF_ACCESS_LOG_LIMITS,
  StaffObservabilityBusyError,
  StaffObservabilityStoreUnavailableError,
} from "@langwatch/staff-access-contract";
import { z } from "zod";

import type { LogCountsRead, LogGroup, LogReaderChannel } from "../log-reader.channel.ts";
import { HttpObservabilityStoreChannel } from "./http.observability-store.channel.ts";

const COUNTS_PATH = "/v1/log-counts";
const STORE = "logs";

const answerSchema = z.object({
  groups: z.array(
    z.object({
      by: z.record(z.string(), z.string()),
      points: z.array(z.tuple([z.number().int(), z.number().int().nonnegative()])),
    }),
  ),
});

/**
 * The log reader's one route, called with the token the deployment mounts. A reader too old to
 * have the route answers 404, read here as unsupported.
 */
export class HttpLogReaderChannel implements LogReaderChannel {
  private constructor(private readonly store: HttpObservabilityStoreChannel) {}

  static create({
    endpoint,
    tokenFile,
    timeoutMs = STAFF_ACCESS_LOG_LIMITS.timeoutMs,
    maxBytes = STAFF_ACCESS_LOG_LIMITS.maxBytes,
  }: {
    endpoint: string;
    tokenFile: string;
    timeoutMs?: number;
    maxBytes?: number;
  }): HttpLogReaderChannel {
    return new HttpLogReaderChannel(
      HttpObservabilityStoreChannel.create({
        store: STORE,
        origin: endpoint,
        headersOf: async () => ({ authorization: `Bearer ${await tokenOf(tokenFile)}` }),
        assertStatus,
        timeoutMs,
        maxBytes,
      }),
    );
  }

  async countRecords({ signal, ...read }: LogCountsRead): Promise<LogGroup[]> {
    return this.store.readJson({
      path: COUNTS_PATH,
      parameters: {
        message: read.log,
        start: read.startSeconds,
        end: read.endSeconds,
        step: read.stepSeconds,
        by: read.by.join(","),
        ...(read.service === undefined ? {} : { service: read.service }),
        ...(read.level === undefined ? {} : { level: read.level }),
        ...(read.tenantIds === undefined ? {} : { tenants: read.tenantIds.join(",") }),
      },
      signal,
      understand: (body) => answerSchema.parse(body).groups,
    });
  }
}

/** The token as it is now: the file is rotated in place, so it is read for every call. */
async function tokenOf(path: string): Promise<string> {
  const token = await readFile(path, "utf8").then(
    (text) => text.trim(),
    () => "",
  );
  if (token === "") {
    throw new StaffObservabilityStoreUnavailableError({ store: STORE, reason: "unauthenticated" });
  }
  return token;
}

function assertStatus(status: number): void {
  if (status === 429) throw new StaffObservabilityBusyError({ store: STORE, limit: "store" });
  if (status === 401 || status === 404) {
    throw new StaffObservabilityStoreUnavailableError({
      store: STORE,
      reason: status === 401 ? "unauthenticated" : "unsupported",
    });
  }
}

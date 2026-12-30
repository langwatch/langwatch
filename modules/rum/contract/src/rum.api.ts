import { moduleApi, type Named } from "@langwatch/module";
import { z } from "zod";

/** The headers the door reads to tell the app's own pages from any other site. */
const rumReportHeadersSchemaDefinition = z.object({
  origin: z.string().optional(),
  referer: z.string().optional(),
  "sec-fetch-site": z.string().optional(),
});
export interface RumReportHeadersSchema extends Named<typeof rumReportHeadersSchemaDefinition> {}
export const rumReportHeadersSchema: RumReportHeadersSchema = rumReportHeadersSchemaDefinition;

/** One browser trace export as the ingest door received it; every field is untrusted. */
export type BrowserTraceReport = Readonly<{
  /** The OTLP/JSON body, already capped in bytes by the door. */
  body: string;
  /** The `Origin`, `Referer` and `Sec-Fetch-Site` headers as the browser sent them. */
  origin: string | undefined;
  referer: string | undefined;
  fetchSite: string | undefined;
  /** The caller's address as the door resolved it, or null where none was. */
  callerAddress: string | null;
}>;

/** The platform's own browser telemetry, proxied to its collector (ADR-058). */
export interface RumApi {
  /** Validates and forwards one export; a refusal is a handled error. */
  ingestBrowserTraces(report: BrowserTraceReport): Promise<void>;
}

export const RumApi = moduleApi<RumApi>()("rum");

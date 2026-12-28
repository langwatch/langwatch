import { describe, expect, it, vi } from "vitest";

import { googleDlpLocationOf } from "../../../rules/google-dlp-location.rules.ts";
import { GoogleDlpRedactionService } from "../../../services/google-dlp-redaction.service.ts";
import type { PiiAnalysisMetricsOtelService } from "../../../services/pii-analysis-metrics-otel.service.ts";
import { HttpGoogleDlpChannel } from "../http.google-dlp.channel.ts";

/** Counters, not spies: the package clears mocks per test, which would hide a load at import. */
const { sdk, inspectContent, clientOptions } = vi.hoisted(() => ({
  sdk: { loads: 0, clients: 0 },
  inspectContent: vi.fn(),
  clientOptions: [] as unknown[],
}));

vi.mock("@google-cloud/dlp", () => {
  sdk.loads += 1;
  return {
    DlpServiceClient: class {
      constructor(options: unknown) {
        sdk.clients += 1;
        clientOptions.push(options);
      }
      inspectContent = inspectContent;
      close = vi.fn();
    },
  };
});

const credential = JSON.stringify({ project_id: "test-project" });

class SilentMetrics implements Pick<
  PiiAnalysisMetricsOtelService,
  "analysisCalled" | "analysisObserved" | "analysisFinished"
> {
  analysisCalled(): void {}
  analysisObserved(): void {}
  analysisFinished(): void {}
}

describe("HttpGoogleDlpChannel", () => {
  describe("given DLP is opted out while credentials are present", () => {
    /** @scenario "Google DLP loads its cloud SDK only when enabled and used" */
    it("never loads the SDK, at construction or when a check is refused", async () => {
      const service = GoogleDlpRedactionService.create({
        dlp: HttpGoogleDlpChannel.create({ credential }),
        disabled: true,
        metrics: new SilentMetrics(),
      });

      await expect(
        service.clear({ text: "call me at 555-123-4567", piiRedactionLevel: "STRICT" }),
      ).rejects.toThrow("LANGWATCH_DISABLE_GOOGLE_DLP");
      expect(sdk).toEqual({ loads: 0, clients: 0 });
      expect(inspectContent).not.toHaveBeenCalled();
    });
  });

  describe("given a credentialed channel", () => {
    /** @scenario "Google DLP loads its cloud SDK only when enabled and used" */
    it("opens one client on first inspection, shared by concurrent inspections", async () => {
      inspectContent.mockResolvedValue([{ result: { findings: [] } }]);
      const channel = HttpGoogleDlpChannel.create({ credential });
      expect(sdk.loads).toBe(0);

      await Promise.all([
        channel.inspect({ text: "a", infoTypes: ["EMAIL_ADDRESS"] }),
        channel.inspect({ text: "b", infoTypes: ["EMAIL_ADDRESS"] }),
      ]);

      expect(sdk).toEqual({ loads: 1, clients: 1 });
      expect(inspectContent).toHaveBeenCalledTimes(2);
      await channel.close();
    });
  });

  describe("given a residency setting", () => {
    /** @scenario "Under EU residency DLP inspects in europe-west4" */
    it("names the europe-west4 location in the inspection's parent", async () => {
      inspectContent.mockResolvedValue([{ result: { findings: [] } }]);
      const channel = HttpGoogleDlpChannel.create({
        credential,
        location: googleDlpLocationOf("eu"),
      });

      await channel.inspect({ text: "a", infoTypes: ["EMAIL_ADDRESS"] });

      expect(inspectContent).toHaveBeenLastCalledWith(
        expect.objectContaining({ parent: "projects/test-project/locations/europe-west4" }),
      );
      expect(clientOptions.at(-1)).toMatchObject({
        apiEndpoint: "dlp.europe-west4.rep.googleapis.com",
      });
      await channel.close();
    });

    /** @scenario "Without a residency setting DLP keeps the global location" */
    it("names the global location when residency is any", async () => {
      inspectContent.mockResolvedValue([{ result: { findings: [] } }]);
      const channel = HttpGoogleDlpChannel.create({
        credential,
        location: googleDlpLocationOf("any"),
      });

      await channel.inspect({ text: "a", infoTypes: ["EMAIL_ADDRESS"] });

      expect(inspectContent).toHaveBeenLastCalledWith(
        expect.objectContaining({ parent: "projects/test-project/locations/global" }),
      );
      expect(clientOptions.at(-1)).not.toHaveProperty("apiEndpoint");
      await channel.close();
    });
  });
});

import { describe, expect, it } from "vitest";

import { explainHandledError, supplementalTips } from "../presentation.ts";
import { remediation } from "../remediation.ts";

const CODE = "legacy_project_key_ingestion_only";

describe("a project's own key refused beyond sending data", () => {
  /** @scenario "The web copy for a refused project key is true of shared and personal projects" */
  it("says what the key does in either kind of project, and what to use instead", () => {
    const { tips = [], docsUrl } = remediation(CODE);
    const { title, description } = explainHandledError({
      code: CODE,
      meta: {},
      httpStatus: 403,
      fault: "customer",
      retryable: false,
      tips,
      docsUrl,
      traceId: undefined,
      reasons: [],
    });

    expect(title).toBe("This project key can't do that");
    expect(description).toBe(
      "The project's own key sends traces, logs, metrics and tracked events. A shared project can allow it more, a personal project cannot. For anything else, create a personal key in Settings > API Keys and use that.",
    );
    expect(supplementalTips({ tips, description })).toEqual([
      "On a personal project, only a personal key made by the project's owner works; a service key is refused there",
    ]);
    expect(docsUrl).toBe("https://docs.langwatch.ai/platform/api-keys");
  });
});

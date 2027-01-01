import { describe, expect, it, vi } from "vitest";

import { TraceStoredContentService } from "../trace-stored-content.service.ts";

const NOTHING = { records: 0, recordsSinceChange: 0, oldestAt: null };

describe("TraceStoredContentService", () => {
  /** @scenario A dropped category looks only at the Claude Code fields that can hold it */
  it("looks only for the fields that can hold a system prompt", async () => {
    const countSpans = vi.fn(async () => NOTHING);
    const service = TraceStoredContentService.create({ stored: { countSpans } });

    await service.countStoredSpanContent({
      projectId: "project-1",
      categories: ["system"],
      since: 1,
      changedAt: 2,
    });

    expect(countSpans).toHaveBeenCalledWith({
      tenantId: "project-1",
      since: 1,
      changedAt: 2,
      places: [
        {
          spanName: "claude_code.llm_request",
          eventName: null,
          keys: ["system_reminders", "system_prompt_preview", "user_system_prompt"],
        },
      ],
    });
  });
});

// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * @vitest-environment node
 *
 * Sends held until an Accept's reads are done. @see enterprise/modules/nurturing/specs/nurturing.feature
 */
import { describe, expect, it, vi } from "vitest";

import { HttpCustomerIoChannel } from "../../channels/http/http.customer-io.channel.ts";
import { MemoryNurturingRepositories } from "../../repositories/memory/memory.nurturing.repositories.ts";
import { NurturingStagedSendService } from "../nurturing-staged-send.service.ts";
import { peopleWithEmails } from "./nurturing-person-email.test-helpers.ts";

function refusingStage() {
  const fetchFn = vi.fn(async () => new Response(null, { status: 401 }));
  const channel = HttpCustomerIoChannel.create({
    config: { customerIoApiKey: "key", customerIoRegion: "us" },
    fetchFn,
    logger: { error: () => void 0 },
  });
  const { claims } = MemoryNurturingRepositories.create();
  const users = peopleWithEmails({ emails: { "user-1": "jane@example.com" } });
  return NurturingStagedSendService.create({ channel, users, claims });
}

describe("NurturingStagedSendService.commit()", () => {
  /** @scenario A staged send Customer.io refuses fails the Accept */
  it.each([
    {
      call: "identifyUser",
      stage: (stage: NurturingStagedSendService) =>
        stage.channel.identifyUser({ userId: "user-1", traits: { plan: "free" } }),
    },
    {
      call: "groupUser",
      stage: (stage: NurturingStagedSendService) =>
        stage.channel.groupUser({ userId: "user-1", groupId: "org-1", traits: { name: "Acme" } }),
    },
  ])("rejects when Customer.io refuses a staged $call", async ({ stage: make }) => {
    const stage = refusingStage();
    await make(stage);

    await expect(stage.commit()).rejects.toThrow("HTTP 401");
  });
});

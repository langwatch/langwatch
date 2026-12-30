/**
 * @vitest-environment node
 *
 * The provider profile's facts kept for the sign-up screening (ADR-223).
 * @see specs/auth/sign-up-screening.feature
 */
import { describe, expect, it } from "vitest";

import { OAuthProfileEmailChannel } from "../http.oauth-profile-email.channel.ts";

const GITHUB_PROFILE = {
  email: "sam@acme.io",
  login: "sam",
  created_at: "2023-12-04T12:00:00Z",
  public_repos: 10,
  followers: 4,
};
const GOOGLE_PROFILE = { email: "sam@acme.io", hd: "acme.io" };

async function factsAfterMapping(profile: Record<string, unknown>) {
  const channel = OAuthProfileEmailChannel.create();
  const provider = channel.capturing({ mapProfileToUser: async () => ({}) });
  return channel.runWithScope(async () => {
    await provider.mapProfileToUser(profile);
    return channel.findProviderFacts();
  });
}

describe("OAuthProfileEmailChannel", () => {
  /** @scenario "A provider's profile facts reach the screening" */
  it("keeps GitHub's account age, repositories and followers, and Google's hosted domain", async () => {
    await expect(factsAfterMapping(GITHUB_PROFILE)).resolves.toEqual({
      githubAccountCreatedAt: Date.UTC(2023, 11, 4, 12),
      githubPublicRepos: 10,
      githubFollowers: 4,
    });
    await expect(factsAfterMapping(GOOGLE_PROFILE)).resolves.toEqual({
      googleHostedDomain: "acme.io",
    });
  });

  it("keeps nothing for a profile with no such facts, or outside a request", async () => {
    await expect(factsAfterMapping({ email: "sam@acme.io" })).resolves.toBeUndefined();
    expect(OAuthProfileEmailChannel.create().findProviderFacts()).toBeUndefined();
  });
});

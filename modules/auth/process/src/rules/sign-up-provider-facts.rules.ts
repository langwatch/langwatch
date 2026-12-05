/**
 * What a provider's raw profile says about the person, for the sign-up screening's good signs
 * (ADR-223): GitHub's account age, repositories and followers, Google's Workspace domain.
 */
import type { SignUpProviderFacts } from "@langwatch/organization-contract";
import { Temporal } from "@langwatch/time";

/** Empty when the profile carries none of them. */
export function providerFactsOf({
  profile,
}: {
  profile: Record<string, unknown>;
}): SignUpProviderFacts {
  return {
    ...githubAccountCreatedAtOf({ value: profile.created_at }),
    ...countOf({ key: "githubPublicRepos", value: profile.public_repos }),
    ...countOf({ key: "githubFollowers", value: profile.followers }),
    ...(typeof profile.hd === "string" && profile.hd.length > 0
      ? { googleHostedDomain: profile.hd.toLowerCase() }
      : {}),
  };
}

/** GitHub's `created_at`, an ISO instant; anything else is left out. */
function githubAccountCreatedAtOf({ value }: { value: unknown }): Partial<SignUpProviderFacts> {
  if (typeof value !== "string") return {};
  try {
    return { githubAccountCreatedAt: Temporal.Instant.from(value).epochMilliseconds };
  } catch {
    return {};
  }
}

function countOf({
  key,
  value,
}: {
  key: "githubPublicRepos" | "githubFollowers";
  value: unknown;
}): Partial<SignUpProviderFacts> {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? { [key]: value } : {};
}

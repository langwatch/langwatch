/**
 * The users page's sign-up verdicts and its Accept, through organization's `signUpScreening.*`
 * (ADR-219). One read per page of accounts.
 */
import type { SignUpReview } from "@langwatch/organization-contract";
import { useMemo } from "react";

import { api } from "../../../behavior/ops-api.ts";
import { useShowErrorToast } from "../../../behavior/ops-feedback.ts";

export function useSignUpReviews({ userIds }: { userIds: readonly string[] }): Readonly<{
  byUser: ReadonlyMap<string, SignUpReview>;
  loaded: boolean;
  /** A failed read, kept apart from "no screening": the page says so and offers a Retry. */
  error: unknown;
  retry: () => void;
}> {
  const reviews = api.signUpScreening.reviews.useQuery(
    { userIds: [...userIds] },
    { enabled: userIds.length > 0 },
  );
  const byUser = useMemo(
    () => new Map((reviews.data ?? []).map((review) => [review.userId, review])),
    [reviews.data],
  );
  return {
    byUser,
    loaded: reviews.isSuccess,
    error: reviews.error ?? null,
    retry: () => void reviews.refetch(),
  };
}

export function useAcceptSignUp({ onAccepted }: { onAccepted: () => void }) {
  const utils = api.useUtils();
  const showErrorToast = useShowErrorToast();
  return api.signUpScreening.accept.useMutation({
    onSuccess: async () => {
      onAccepted();
      await utils.signUpScreening.reviews.invalidate();
    },
    onError: (error: unknown) =>
      showErrorToast({ error, fallbackTitle: "Couldn't accept the sign-up" }),
  });
}

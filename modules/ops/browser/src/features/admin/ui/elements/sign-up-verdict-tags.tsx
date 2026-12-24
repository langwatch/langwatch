import { Badge, HStack } from "@langwatch/design-system/primitives";
import type { SignUpReview } from "@langwatch/organization-contract";

import { verdictTagOf } from "../../model/sign-up-verdict.ts";
import { EmptyCell } from "./admin-cells.tsx";

/** The account's screening verdict in its colour, and whether it is still under review. */
export function SignUpVerdictTags({ review }: { review: SignUpReview | undefined }) {
  if (!review) return <EmptyCell />;
  const tag = verdictTagOf(review);
  return (
    <HStack gap={1} wrap="wrap">
      <Badge colorPalette={tag.palette} size="sm" data-testid="sign-up-verdict">
        {tag.label}
      </Badge>
      {review.underReview && (
        <Badge colorPalette="orange" variant="outline" size="sm" data-testid="sign-up-under-review">
          Under review
        </Badge>
      )}
      {review.review === "accepted" && (
        <Badge variant="outline" size="sm">
          Accepted
        </Badge>
      )}
    </HStack>
  );
}

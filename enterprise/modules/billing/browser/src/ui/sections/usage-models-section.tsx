/**
 * The Usage page's LangWatch models card, on a hosted organization.
 * @see specs/licensing/usage-page.feature
 */
import { useModelsSpend } from "../../behavior/use-models-spend.ts";
import { UsageModelsCard } from "../blocks/usage-models-card.tsx";

export function UsageModelsSection({ organizationId }: { organizationId: string }) {
  const { spent, allowance } = useModelsSpend({ organizationId });
  return <UsageModelsCard spent={spent} allowance={allowance} />;
}

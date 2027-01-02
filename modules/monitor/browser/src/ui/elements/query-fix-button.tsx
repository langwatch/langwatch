/** The small button under what is wrong with the query, or nothing where it has no fix here. */
import { Button } from "@langwatch/design-system/primitives";

export function QueryFixButton({
  fix,
}: {
  fix: Readonly<{ label: string; onFix: () => void }> | undefined;
}) {
  if (!fix) return null;
  return (
    <Button
      size="xs"
      variant="outline"
      alignSelf="flex-start"
      flexShrink={0}
      onClick={fix.onFix}
      data-testid="query-fix"
    >
      {fix.label}
    </Button>
  );
}

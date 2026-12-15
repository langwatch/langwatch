import { Text } from "@langwatch/design-system/primitives";

/** The words before the metric's name, where the column has room for them. */
const LEAD_IN = { base: "none", xl: "inline" } as const;

/** "Primary metric: correct" as plain text, until the row's runs say what else it offers. */
export function PrimaryMetricLabel({ name }: { name: string }) {
  return (
    <Text textStyle="caption" color="fg.muted" lineClamp={1} lineHeight="24px">
      <Text as="span" display={LEAD_IN}>
        Primary metric:{" "}
      </Text>
      <Text as="span" color="fg" fontWeight="medium">
        {name}
      </Text>
    </Text>
  );
}

import { Text } from "@langwatch/design-system/primitives";

/** Says why Save did nothing, once Save was pressed. */
export function SaveIssues({ message }: { message: string | undefined }) {
  if (message === undefined) return null;
  return (
    <Text
      role="alert"
      textStyle="sm"
      color="fg.error"
      marginX={3}
      marginBottom={2}
      data-testid="save-issues"
    >
      {message}
    </Text>
  );
}

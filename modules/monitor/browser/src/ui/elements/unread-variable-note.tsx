/** Under a variable the judge's prompt never names: what that means, and a button to add it. */
import { Button, HStack, Text } from "@langwatch/design-system/primitives";
import { Tooltip } from "@langwatch/design-system/tooltip";

export function UnreadVariableNote({
  name,
  onRead,
}: {
  name: string;
  onRead: ((name: string) => void) | undefined;
}) {
  return (
    <HStack gap={1.5} paddingLeft={2}>
      <Tooltip
        content={`The judge does not see ${name} until its prompt has {{${name}}} in it.`}
        positioning={{ placement: "top" }}
      >
        <Text as="span" tabIndex={0} color="fg.warning" cursor="help">
          Not in the prompt yet
        </Text>
      </Tooltip>
      {onRead && (
        <Button size="2xs" variant="outline" onClick={() => onRead(name)}>
          Add to the prompt
        </Button>
      )}
    </HStack>
  );
}

import { Text } from "@langwatch/design-system/primitives";

/** A variable as a prompt writes it: {{name}}. */
export function VariableLabel({ name }: { name: string }) {
  return (
    <Text
      textStyle="xs"
      fontFamily="mono"
      fontWeight="semibold"
      color="orange.fg"
      bg="orange.solid/8"
      borderRadius="sm"
      paddingX={1.5}
      paddingY={0.5}
      truncate
    >
      {`{{${name}}}`}
    </Text>
  );
}

import { Text } from "@langwatch/design-system/primitives";
import type { SavedModelNotice } from "@langwatch/model-provider-contract";

/** The line under an evaluation whose model shut down, or shuts down within 30 days. */
export function ModelNotice({ notice }: { notice: SavedModelNotice | undefined }) {
  if (!notice?.isDue) return null;
  return (
    <Text
      textStyle="xs"
      color={notice.isShutDown ? "red.fg" : "orange.fg"}
      data-testid="monitor-model-notice"
    >
      {notice.sentence}
    </Text>
  );
}

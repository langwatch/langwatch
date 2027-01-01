import { Text } from "@langwatch/design-system/primitives";

import type { MissingKeyWords } from "../../model/missing-key-words.ts";

/** Under a check that is off: the key it needs to check anything, when nobody set it up. */
export function MissingKeyNotice({
  words,
  textStyle = "xs",
  brief = false,
}: {
  words: MissingKeyWords | undefined;
  textStyle?: "xs" | "sm";
  /** Only why, where the evaluation's own page says what to do. */
  brief?: boolean;
}) {
  if (!words) return null;
  return (
    <Text textStyle={textStyle} color="orange.fg" data-testid="monitor-missing-key">
      {brief ? words.why : `${words.why} ${words.fix}`}
    </Text>
  );
}

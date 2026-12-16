import type { LangyAskRequest, LangyChatStart, LangyDraftAbout } from "@langwatch/langy-contract";
import { uiTokens } from "@langwatch/module";

/** All another module may do to the panel by asking; Langy's store stays its own. */
export type LangyAsk = {
  ask(request: LangyAskRequest): void;
  /** Starts a new chat about what the reader just made, keeping the open one in the history. */
  startChat(start: LangyChatStart): void;
  /** What the page shows now, null when nothing a draft can be about is on screen. */
  onScreen(about: LangyDraftAbout | null): void;
};

export const LangyAskToken = uiTokens("langy").operations<LangyAsk>("langyAsk");

/** Whether the reader may be offered to ask Langy, answered by Langy in render. */
export type LangyAskGate = {
  useCanAsk(): boolean;
};

export const LangyAskGateToken = uiTokens("langy").hooks<LangyAskGate>("langyAskGate");

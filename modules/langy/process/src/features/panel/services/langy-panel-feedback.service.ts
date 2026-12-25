import {
  type LangyPanelCall,
  type LangyPanelCaller,
  type langyFeedbackPromptShownInputSchema,
  type langyRecordFeedbackInputSchema,
} from "@langwatch/langy-contract";
import { createLogger } from "@langwatch/observability";

import type { LangyService } from "../../../services/langy.service.ts";
import type { LangyPanelAccessService } from "./langy-panel-access.service.ts";

const logger = createLogger("langwatch:langy:panel");

type LangyPanelFeedbackMembers = Readonly<{
  access: Pick<LangyPanelAccessService, "assertPanelAccess">;
  langy: Pick<LangyService, "findByIdVisible" | "markFeedbackShown">;
}>;

/** The panel's feedback procedures: a conversation the caller cannot see is never touched. */
export class LangyPanelFeedbackService {
  static create(members: LangyPanelFeedbackMembers): LangyPanelFeedbackService {
    return new LangyPanelFeedbackService(members);
  }

  private constructor(private readonly members: LangyPanelFeedbackMembers) {}

  /** Ids the caller cannot see are dropped, never attached, so feedback cannot be forged. */
  async recordFeedback(
    input: LangyPanelCall<typeof langyRecordFeedbackInputSchema>,
  ): Promise<void> {
    await this.members.access.assertPanelAccess(input);
    let conversationId = input.conversationId;
    if (conversationId && !(await this.isVisible({ ...input, conversationId }))) {
      logger.warn(
        { projectId: input.projectId, conversationId, userId: input.caller.userId },
        "dropping langy feedback ids for a conversation the caller cannot see",
      );
      conversationId = undefined;
    }
    logger.debug(
      {
        event: "langy_feedback",
        projectId: input.projectId,
        userId: input.caller.userId,
        conversationId,
        rating: input.rating,
        sentiment: input.sentiment,
        shareConversationConsent: input.shareConversationConsent ?? false,
        hasTrace: Boolean(conversationId && input.traceId),
      },
      "no product-analytics sink is composed: langy feedback is not recorded",
    );
  }

  /** Showing the card counts as asking; a conversation the caller cannot see is a no-op. */
  async markFeedbackPromptShown(
    input: LangyPanelCall<typeof langyFeedbackPromptShownInputSchema>,
  ): Promise<void> {
    await this.members.access.assertPanelAccess(input);
    if (!(await this.isVisible(input))) {
      logger.warn(
        {
          projectId: input.projectId,
          conversationId: input.conversationId,
          userId: input.caller.userId,
        },
        "dropping langy feedback-shown mark for a conversation the caller cannot see",
      );
      return;
    }
    await this.members.langy.markFeedbackShown({
      userId: input.caller.userId,
      conversationId: input.conversationId,
    });
  }

  private async isVisible(input: {
    caller: LangyPanelCaller;
    projectId: string;
    conversationId: string;
  }): Promise<boolean> {
    const conversation = await this.members.langy.findByIdVisible({
      id: input.conversationId,
      projectId: input.projectId,
      userId: input.caller.userId,
    });
    return conversation !== null;
  }
}

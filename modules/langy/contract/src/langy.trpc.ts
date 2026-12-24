/**
 * Every `langy.*` procedure the panel calls, declared once: name, kind, input, answer.
 * Spec: modules/langy/specs/langy-panel-trpc.feature
 */
import { defineTrpcContract } from "@langwatch/module";
import { z } from "zod";

import { LANGY_CONVERSATION_EVENT_TYPES } from "./constants.ts";
import {
  langyCodeAccessPreferenceSchema,
  langyLocalRecordSchema,
  langyLocalWorkspaceStatusSchema,
} from "./features/local-control/langy.local-control-http.ts";
import {
  langyAttachmentConfirmInputSchema,
  langyAttachmentSchema,
  langyAttachmentUploadInputSchema,
  langyAttachmentUploadSchema,
} from "./langy-attachments.ts";
import {
  langyAnswerLocalPermissionInputSchema,
  langyAnswerQuestionInputSchema,
  langyClaimUiActionInputSchema,
  langyCompleteUiActionInputSchema,
  langyContinueConversationInputSchema,
  langyControlRequestRenewedSchema,
  langyRenewControlRequestInputSchema,
  langyPanelConversationInputSchema,
  langyPanelCreateConversationInputSchema,
  langyEgressGetInputSchema,
  langyEgressSetInputSchema,
  langyEgressStateSchema,
  langyEventsAfterInputSchema,
  langyFeedbackPromptShownInputSchema,
  langyForkInputSchema,
  langyListInputSchema,
  langyLocalAnsweredSchema,
  langyLocalDisconnectedSchema,
  langyLocalPolicySchema,
  langyProjectInputSchema,
  langyRecordFeedbackInputSchema,
  langyRenameInputSchema,
  langySetCodeAccessPreferenceInputSchema,
  langySetLocalPolicyInputSchema,
  langyStopTurnPanelInputSchema,
  langyTurnStreamInputSchema,
  langyWarmWorkerInputSchema,
} from "./langy-trpc.schemas.ts";
import {
  langyConversationDeletedSchema,
  langyConversationDetailSchema,
  langyConversationEventPageDtoSchema,
  langyConversationListPageDtoSchema,
  langyConversationMessagesDtoSchema,
  langyConversationUpdateFrameSchema,
  langyModelsAllowedSchema,
  langyTeamAccessDtoSchema,
  langyTurnStartedSchema,
  langyTurnStoppedSchema,
  langyUiActionClaimedSchema,
  langyUiActionCompletedSchema,
  langyWarmedWorkerSchema,
} from "./langy.dtos.ts";
import { langyStreamFrameSchema } from "./langy.stream-entry.ts";

export const langyTrpc = defineTrpcContract("langy")
  .query("list")
  .withInput(langyListInputSchema)
  .withOutput(langyConversationListPageDtoSchema)

  .query("conversationEventsAfter")
  .withInput(langyEventsAfterInputSchema)
  .withOutput(langyConversationEventPageDtoSchema)

  /** Null while the conversation is not visible, including one whose fold is not projected yet. */
  .query("detail")
  .withInput(langyPanelConversationInputSchema)
  .withOutput(langyConversationDetailSchema.nullable())

  // The panel's thread follows the turn's durable steps through read hints, so a tab
  // that was asleep or offline catches up without polling.
  .query("messages", {
    invalidatedBy: [
      LANGY_CONVERSATION_EVENT_TYPES.AGENT_TURN_ACCEPTED,
      LANGY_CONVERSATION_EVENT_TYPES.USER_WAIT_STARTED,
      LANGY_CONVERSATION_EVENT_TYPES.USER_WAIT_ENDED,
      LANGY_CONVERSATION_EVENT_TYPES.CONVERSATION_HANDOFF_PENDING,
      LANGY_CONVERSATION_EVENT_TYPES.AGENT_RESPONDED,
      LANGY_CONVERSATION_EVENT_TYPES.AGENT_RESPONSE_FAILED,
    ],
  })
  .withInput(langyPanelConversationInputSchema)
  .withOutput(langyConversationMessagesDtoSchema)

  .mutation("deleteConversation")
  .withInput(langyPanelConversationInputSchema)
  .withOutput(langyConversationDeletedSchema)

  /** An image for the next message: a signed URL to PUT it to (ADR-158). */
  .mutation("createAttachmentUpload")
  .withInput(langyAttachmentUploadInputSchema)
  .withOutput(langyAttachmentUploadSchema)

  .mutation("confirmAttachmentUpload")
  .withInput(langyAttachmentConfirmInputSchema)
  .withOutput(langyAttachmentSchema)

  .mutation("renameConversation")
  .withInput(langyRenameInputSchema)
  .withOutput(langyConversationDetailSchema)

  .mutation("forkConversation")
  .withInput(langyForkInputSchema)
  .withOutput(langyConversationDetailSchema)

  .mutation("createConversation")
  .withInput(langyPanelCreateConversationInputSchema)
  .withOutput(langyTurnStartedSchema)

  .mutation("continueConversation")
  .withInput(langyContinueConversationInputSchema)
  .withOutput(langyTurnStartedSchema)

  .mutation("stopTurn")
  .withInput(langyStopTurnPanelInputSchema)
  .withOutput(langyTurnStoppedSchema)

  .mutation("claimUiAction")
  .withInput(langyClaimUiActionInputSchema)
  .withOutput(langyUiActionClaimedSchema)

  .mutation("completeUiAction")
  .withInput(langyCompleteUiActionInputSchema)
  .withOutput(langyUiActionCompletedSchema)

  .mutation("answerLocalPermission")
  .withInput(langyAnswerLocalPermissionInputSchema)
  .withOutput(langyLocalAnsweredSchema)

  .mutation("answerQuestion")
  .withInput(langyAnswerQuestionInputSchema)
  .withOutput(langyLocalAnsweredSchema)

  .mutation("setLocalPolicy")
  .withInput(langySetLocalPolicyInputSchema)
  .withOutput(langyLocalPolicySchema)

  .mutation("disconnectLocalWorkspace")
  .withInput(langyPanelConversationInputSchema)
  .withOutput(langyLocalDisconnectedSchema)

  .mutation("setCodeAccessPreference")
  .withInput(langySetCodeAccessPreferenceInputSchema)
  .withOutput(langyCodeAccessPreferenceSchema)

  .query("getCodeAccessPreference")
  .withInput(langyProjectInputSchema)
  .withOutput(langyCodeAccessPreferenceSchema)

  .query("localRecord", {
    invalidatedBy: [
      LANGY_CONVERSATION_EVENT_TYPES.USER_WAIT_STARTED,
      LANGY_CONVERSATION_EVENT_TYPES.USER_WAIT_ENDED,
      LANGY_CONVERSATION_EVENT_TYPES.LOCAL_WORKSPACE_CONNECTED,
      LANGY_CONVERSATION_EVENT_TYPES.LOCAL_WORKSPACE_DISCONNECTED,
    ],
  })
  .withInput(langyPanelConversationInputSchema)
  .withOutput(langyLocalRecordSchema)

  .query("getLocalWorkspace", {
    invalidatedBy: [
      LANGY_CONVERSATION_EVENT_TYPES.LOCAL_WORKSPACE_CONNECTED,
      LANGY_CONVERSATION_EVENT_TYPES.LOCAL_WORKSPACE_DISCONNECTED,
    ],
  })
  .withInput(langyPanelConversationInputSchema)
  .withOutput(langyLocalWorkspaceStatusSchema)

  .mutation("renewLocalControlRequest")
  .withInput(langyRenewControlRequestInputSchema)
  .withOutput(langyControlRequestRenewedSchema)

  /** A warm failure is a cold start, never an error. */
  .mutation("warmWorker")
  .withInput(langyWarmWorkerInputSchema)
  .withOutput(langyWarmedWorkerSchema)

  .query("modelsAllowed")
  .withInput(langyProjectInputSchema)
  .withOutput(langyModelsAllowedSchema)

  /** Whether the reader may start team conversations here, and who is on the team. */
  .query("teamAccess")
  .withInput(langyProjectInputSchema)
  .withOutput(langyTeamAccessDtoSchema)

  .mutation("recordFeedback")
  .withInput(langyRecordFeedbackInputSchema)

  .mutation("feedbackPromptShown")
  .withInput(langyFeedbackPromptShownInputSchema)

  .subscription("onConversationUpdate")
  .withInput(langyProjectInputSchema)
  .withOutput(langyConversationUpdateFrameSchema)

  .subscription("onTurnStream")
  .withInput(langyTurnStreamInputSchema)
  .withOutput(langyStreamFrameSchema)
  .build();

/** The project's egress allow-list editor; `set` wants `langy:manage`, behind the same gate. */
export const langyEgressTrpc = defineTrpcContract("langyEgress")
  .query("get")
  .withInput(langyEgressGetInputSchema)
  .withOutput(langyEgressStateSchema)

  .mutation("set")
  .withInput(langyEgressSetInputSchema)
  .withOutput(langyEgressStateSchema)
  .build();

/**
 * The `setupSkills.*` namespace: setup instructions the empty states copy
 * for a coding agent, kept server-side (~100 kB of markdown) until a reader opens the menu.
 * Spec: specs/skills/empty-state-skill-setup.feature
 */

export const setupSkillsTrpc = defineTrpcContract("setupSkills")
  .query("getPrompt")
  .withInput(z.object({ projectId: z.string(), skill: z.string() }))
  .withOutput(z.object({ body: z.string() }).strict())
  .build();

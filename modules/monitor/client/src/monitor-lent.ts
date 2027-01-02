/**
 * Extension points monitor's online evaluation editor and list host, lent by peers (§10.1), and
 * the PII price question monitor lends. Automation lends the follow-up actions and the notes.
 */
import { uiTokens } from "@langwatch/module";

/** What runs once the evaluation itself is saved; the editor awaits it before leaving. */
export type OnlineEvaluationSavedHandler = (saved: {
  monitorId: string;
  name: string;
}) => Promise<void>;

/** The "Follow-up actions" row of the editor's When it runs section. */
export type OnlineEvaluationFollowUpActionsProps = {
  projectId: string;
  /** Undefined for a new evaluation: its actions save once it has an id. */
  monitorId: string | undefined;
  /** Hands the editor the save to run after its own, or undefined when there is none. */
  registerSave: (save: OnlineEvaluationSavedHandler | undefined) => void;
  /** Whether Save was pressed, so the row marks what its ticked actions miss. */
  showIssues: boolean;
  /** Tells the editor a ticked action misses something, which blocks the evaluation's save. */
  onBlockedChange: (blocked: boolean) => void;
  /** Tells the editor whether the row differs from what is saved, so leaving asks first. */
  onChangedChange?: (changed: boolean) => void;
  /** At batch level only the alert is offered; a dataset or label already ticked stays shown. */
  isBatch?: boolean;
  /** Takes the evaluation off batch level, offered where an action is off because of it. */
  leaveBatch?: { label: string; onFix: () => void };
  /** The scores a score judge answers with, so an average score alert starts inside them. */
  scoreRange?: { min: number; max: number };
  /** Whether results carry a score or a pass or fail; undefined when the engine does not say. */
  answers?: "score" | "verdict";
  /** The variables the evaluation is given, which a dataset column can take. */
  variables?: readonly string[];
};

export const OnlineEvaluationFollowUpActionsToken = uiTokens(
  "monitor",
).extension<OnlineEvaluationFollowUpActionsProps>("onlineEvaluationFollowUpActions");

/** Empty once it may be switched on; "enabled: false" where a member saves it switched off. */
export type PiiPriceAnswer = { enabled?: false };

/** The price of PII detection, asked before a peer's form saves one that is on. */
export type PiiPriceQuestionProps = {
  projectId: string;
  /** Whether the save can be written switched off, for a member who may not accept the price. */
  offersOff?: boolean;
  /** Labels about to move to PII detection: asked only where something that is on follows one. */
  movedLabels?: { evaluatorId: string; labels: readonly string[] };
  /** Called at once where there is no price to agree to. */
  onConfirm: (answer: PiiPriceAnswer) => void;
  onClose: () => void;
};

export const PiiPriceQuestionToken =
  uiTokens("monitor").component<PiiPriceQuestionProps>("piiPriceQuestion");

/** What a peer's list of guardrails that detect PII says once above them. */
export type PiiGuardrailsNoticeProps = { projectId: string };

/** Draws nothing while their price is accepted and their monthly maximum is not reached. */
export const PiiGuardrailsNoticeToken =
  uiTokens("monitor").component<PiiGuardrailsNoticeProps>("piiGuardrailsNotice");

/** The evaluator page: How to judge beside Test it, with its own header and Save. */
export type EvaluatorEditorPageProps = {
  projectId: string;
  projectSlug: string;
  /** Absent for a new evaluator. */
  evaluatorId?: string | undefined;
  /** The template a new evaluator starts from. */
  templateId?: string | undefined;
};

/** Lent by monitor to evaluator's screens, as the judge and the query are monitor's to edit. */
export const EvaluatorEditorPageToken =
  uiTokens("monitor").component<EvaluatorEditorPageProps>("evaluatorEditorPage");

/** A line in the delete prompt saying what is deleted with the evaluation. */
export type OnlineEvaluationDeleteNoteProps = { projectId: string; monitorId: string };

export const OnlineEvaluationDeleteNoteToken = uiTokens(
  "monitor",
).extension<OnlineEvaluationDeleteNoteProps>("onlineEvaluationDeleteNote");

/** The form a person corrects one evaluation result with, lent to the trace drawer (ADR-283). */
export type EvaluationCorrectionFormProps = {
  projectId: string;
  evaluationId: string;
  /** Whether the person may change the judge (`evaluations:update`), and so teach it. */
  canTeach: boolean;
  onClose: () => void;
  /** The correction is kept; its example may still be on its way. */
  onCorrected: () => void;
  /** Everything asked for is kept, said in words. */
  onSaved: (words: string) => void;
};

export const EvaluationCorrectionFormToken = uiTokens(
  "monitor",
).component<EvaluationCorrectionFormProps>("evaluationCorrectionForm");

/** A line in the replicate prompt, drawn once another project is picked, saying what stays. */
export type OnlineEvaluationReplicateNoteProps = { projectId: string; monitorId: string };

export const OnlineEvaluationReplicateNoteToken = uiTokens(
  "monitor",
).extension<OnlineEvaluationReplicateNoteProps>("onlineEvaluationReplicateNote");

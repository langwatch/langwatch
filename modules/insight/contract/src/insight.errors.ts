import { HandledError } from "@langwatch/handled-error";

/** An insight the project does not have, or one another person owns: the two answer alike. */
export class InsightNotFoundError extends HandledError {
  declare readonly code: "insight_not_found";

  constructor(readonly insightId: string) {
    super("insight_not_found", "Insight not found.", {
      httpStatus: 404,
      fault: "customer",
      meta: { insightId },
    });
    this.name = "InsightNotFoundError";
  }
}

/** An insights procedure called while `release_insights` is off for the project. */
export class InsightsNotEnabledError extends HandledError {
  declare readonly code: "insights_not_enabled";

  constructor() {
    super("insights_not_enabled", "Insights are not enabled for this project.", {
      httpStatus: 403,
    });
    this.name = "InsightsNotEnabledError";
  }
}

/** A card action, comment, postpone or agent read while `release_insight_actions` is off. */
export class InsightActionsNotEnabledError extends HandledError {
  declare readonly code: "insight_actions_not_enabled";

  constructor() {
    super("insight_actions_not_enabled", "Insight actions are not enabled for this project.", {
      httpStatus: 403,
    });
    this.name = "InsightActionsNotEnabledError";
  }
}

/** A click on an action the insight does not hold, as after a later run replaced its actions. */
export class InsightActionNotFoundError extends HandledError {
  declare readonly code: "insight_action_not_found";

  constructor(input: { insightId: string; actionId: string }) {
    super("insight_action_not_found", "That action is not on this insight.", {
      httpStatus: 404,
      fault: "customer",
      meta: { insightId: input.insightId, actionId: input.actionId },
    });
    this.name = "InsightActionNotFoundError";
  }
}

/** Langy is answering in the conversation and does not queue; nothing was posted. */
export class InsightLangyBusyError extends HandledError {
  declare readonly code: "insight_langy_busy";

  constructor() {
    super("insight_langy_busy", "Langy is still answering in this conversation.", {
      httpStatus: 409,
      retryable: true,
    });
    this.name = "InsightLangyBusyError";
  }
}

/** The deployment has no way to post to Langy as a member yet; nothing was posted. */
export class InsightLangyUnavailableError extends HandledError {
  declare readonly code: "insight_langy_unavailable";

  constructor() {
    super("insight_langy_unavailable", "Posting an insight's action to Langy is not available.", {
      httpStatus: 503,
      fault: "platform",
    });
    this.name = "InsightLangyUnavailableError";
  }
}

/** Neither the insight's schedule nor its filing names a Langy conversation to post into. */
export class InsightConversationMissingError extends HandledError {
  declare readonly code: "insight_conversation_missing";

  constructor(readonly insightId: string) {
    super("insight_conversation_missing", "This insight has no Langy conversation to post into.", {
      httpStatus: 409,
      fault: "customer",
      meta: { insightId },
    });
    this.name = "InsightConversationMissingError";
  }
}

/** Insights are per person: a key that belongs to no person has nobody's insights to read. */
export class InsightPersonalKeyRequiredError extends HandledError {
  declare readonly code: "insight_personal_key_required";

  constructor() {
    super("insight_personal_key_required", "Reading insights needs an API key of a person.", {
      httpStatus: 403,
      fault: "customer",
    });
    this.name = "InsightPersonalKeyRequiredError";
  }
}

/**
 * A press or comment on a team insight while Langy cannot run the team's turn that answers it
 * (ADR-006, decision 13); nothing was posted or recorded. Langy's own refusal,
 * `langy_unattended_team_unavailable`, answers as this one.
 */
export class InsightTeamTurnUnavailableError extends HandledError {
  declare readonly code: "insight_team_turn_unavailable";

  constructor() {
    super("insight_team_turn_unavailable", "The team's Langy cannot answer this card yet.", {
      httpStatus: 403,
      fault: "customer",
    });
    this.name = "InsightTeamTurnUnavailableError";
  }
}

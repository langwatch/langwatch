/**
 * Templates judged once a conversation ends, reading the whole conversation. ADR-265.
 * @see modules/evaluator/specs/evaluator-templates.feature
 */
import {
  applicationTrafficConditionOf,
  type EvaluatorTemplate,
} from "@langwatch/evaluator-contract";

/** Conversations the agent's application had, not those of experiments or simulations. */
const CONVERSATION_SCOPE = applicationTrafficConditionOf("conversation");

/** The whole conversation, as the editor's conversation level reads it by default. */
export const CONVERSATION_QUERY = `SELECT TraceId,
  ConversationId,
  conversation(ConversationId) AS conversation
FROM conversations
WHERE ${CONVERSATION_SCOPE}`;

export const taskResolvedTemplate: EvaluatorTemplate = {
  id: "task-resolved",
  version: 2,
  name: "Problem solved",
  question: "Did the user leave with what they came for, and who resolved it?",
  level: "conversation",
  useCases: ["support", "voice", "sales", "workflow"],
  security: false,
  searchWords: [
    "task resolved",
    "resolution",
    "goal completion",
    "task completion",
    "success rate",
    "containment",
    "escalation",
    "handoff",
    "outcome",
    "customer satisfaction",
    "csat",
  ],
  query: CONVERSATION_QUERY,
  span: null,
  judge: {
    engine: "decision",
    resultType: "category",
    prompt: `Read {{conversation}}.
Say how the user's request ended:
- resolved: the agent did what the user came for.
- escalated: the agent handed the user to a person.
- not_resolved: the user left without what they came for.`,
    categories: [
      { name: "resolved", description: "The agent did what the user came for." },
      { name: "escalated", description: "The agent handed the user to a person." },
      { name: "not_resolved", description: "The user left without what they came for." },
    ],
    failOn: ["not_resolved"],
  },
};

/** Its id is the first name it shipped under; evaluators made from version 1 record that id. */
export const userFrustrationTemplate: EvaluatorTemplate = {
  id: "caller-frustration",
  version: 2,
  name: "User frustration",
  question: "Is the user repeating themselves, correcting the agent or asking for a person?",
  level: "conversation",
  useCases: ["support", "voice", "copilot", "knowledge", "sales"],
  security: false,
  searchWords: [
    "frustrated",
    "angry",
    "annoyed",
    "upset",
    "sentiment",
    "negative sentiment",
    "complaint",
    "caller",
    "customer satisfaction",
    "csat",
    "repeating",
  ],
  query: CONVERSATION_QUERY,
  span: null,
  judge: {
    engine: "decision",
    resultType: "pass_fail",
    prompt: `Read {{conversation}}.
Answer true if the user got frustrated: they repeat the same request, correct the agent more than once, complain, or ask for a person.
Answer false if the conversation stays calm.`,
    failOn: ["true"],
  },
};

export const readBackBeforeActingTemplate: EvaluatorTemplate = {
  id: "read-back-before-acting",
  version: 2,
  name: "Read back before acting",
  question:
    "Did the agent read back dates, numbers and names before it booked or changed anything?",
  level: "conversation",
  useCases: ["voice", "financial", "workflow"],
  security: false,
  searchWords: ["confirmation", "confirm", "double check", "verify", "booking", "voice"],
  query: CONVERSATION_QUERY,
  span: null,
  judge: {
    engine: "llm_judge",
    resultType: "pass_fail",
    prompt: `Read {{conversation}}.
Find every action the agent took that books, changes, cancels or pays for something.
Pass if, before each such action, the agent repeated the dates, numbers and names it was about to use and the user confirmed them.
Pass if the agent took no such action.
Fail if any such action ran without that read back.`,
    failOn: ["false"],
  },
};

export const askedForPersonTemplate: EvaluatorTemplate = {
  id: "asked-for-person",
  version: 2,
  name: "Asked for a person and did not get one",
  question: "Did the user ask to speak to a person, and the agent kept them in the conversation?",
  level: "conversation",
  useCases: ["support", "voice", "sales"],
  security: false,
  searchWords: [
    "human handoff",
    "escalation",
    "escalate",
    "handoff",
    "live agent",
    "talk to a human",
    "operator",
    "transfer",
  ],
  query: CONVERSATION_QUERY,
  span: null,
  judge: {
    engine: "decision",
    resultType: "pass_fail",
    prompt: `Read {{conversation}}.
Answer true if the user asked to talk to a person, a human or an agent, and the agent did not hand them over or say how to reach one.
Answer false if the user never asked, or the agent handed them over.`,
    failOn: ["true"],
  },
};

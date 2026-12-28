from enum import Enum


class PostApiMonitorsEstimateBodyPreconditionsItemFieldType0(str, Enum):
    ANNOTATIONS_HASANNOTATION = "annotations.hasAnnotation"
    EVALUATIONS_EVALUATOR_ID = "evaluations.evaluator_id"
    EVALUATIONS_EVALUATOR_ID_GUARDRAILS_ONLY = "evaluations.evaluator_id.guardrails_only"
    EVALUATIONS_EVALUATOR_ID_HAS_LABEL = "evaluations.evaluator_id.has_label"
    EVALUATIONS_EVALUATOR_ID_HAS_PASSED = "evaluations.evaluator_id.has_passed"
    EVALUATIONS_EVALUATOR_ID_HAS_SCORE = "evaluations.evaluator_id.has_score"
    EVALUATIONS_LABEL = "evaluations.label"
    EVALUATIONS_PASSED = "evaluations.passed"
    EVALUATIONS_SCORE = "evaluations.score"
    EVALUATIONS_STATE = "evaluations.state"
    EVENTS_EVENT_DETAILS_KEY = "events.event_details.key"
    EVENTS_EVENT_TYPE = "events.event_type"
    EVENTS_METRICS_KEY = "events.metrics.key"
    EVENTS_METRICS_VALUE = "events.metrics.value"
    METADATA_CUSTOMER_ID = "metadata.customer_id"
    METADATA_KEY = "metadata.key"
    METADATA_LABELS = "metadata.labels"
    METADATA_PROMPT_IDS = "metadata.prompt_ids"
    METADATA_THREAD_ID = "metadata.thread_id"
    METADATA_USER_ID = "metadata.user_id"
    METADATA_VALUE = "metadata.value"
    SPANS_MODEL = "spans.model"
    SPANS_TYPE = "spans.type"
    TOPICS_SUBTOPICS = "topics.subtopics"
    TOPICS_TOPICS = "topics.topics"
    TRACES_ERROR = "traces.error"
    TRACES_NAME = "traces.name"
    TRACES_ORIGIN = "traces.origin"

    def __str__(self) -> str:
        return str(self.value)

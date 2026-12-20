from enum import Enum


class PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse200Type2Kind(str, Enum):
    EVALUATOR_CONTENT_FILTERED = "evaluator_content_filtered"
    EVALUATOR_CREDENTIAL_INVALID = "evaluator_credential_invalid"
    EVALUATOR_ERROR = "evaluator_error"
    EVALUATOR_PROVIDER_UNAVAILABLE = "evaluator_provider_unavailable"
    EVALUATOR_RATE_LIMITED = "evaluator_rate_limited"
    EVALUATOR_TIMEOUT = "evaluator_timeout"

    def __str__(self) -> str:
        return str(self.value)

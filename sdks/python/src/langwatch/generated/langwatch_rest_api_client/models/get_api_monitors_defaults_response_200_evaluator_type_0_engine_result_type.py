from enum import Enum


class GetApiMonitorsDefaultsResponse200EvaluatorType0EngineResultType(str, Enum):
    CATEGORY = "category"
    PASS_FAIL = "pass_fail"
    SCORE = "score"

    def __str__(self) -> str:
        return str(self.value)

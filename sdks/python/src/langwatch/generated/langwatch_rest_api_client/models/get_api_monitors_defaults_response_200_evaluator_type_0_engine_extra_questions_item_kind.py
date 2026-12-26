from enum import Enum


class GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItemKind(str, Enum):
    BOOLEAN = "boolean"
    CATEGORY = "category"
    SCORE = "score"

    def __str__(self) -> str:
        return str(self.value)

from enum import Enum


class GetApiEvaluatorsTemplatesResponse200ItemJudgeType3ResultType(str, Enum):
    MATCHED = "matched"
    SCORE = "score"

    def __str__(self) -> str:
        return str(self.value)

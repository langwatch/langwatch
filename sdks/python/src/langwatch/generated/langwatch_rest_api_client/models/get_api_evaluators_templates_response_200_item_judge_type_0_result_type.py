from enum import Enum


class GetApiEvaluatorsTemplatesResponse200ItemJudgeType0ResultType(str, Enum):
    CATEGORY = "category"
    PASS_FAIL = "pass_fail"
    SCORE = "score"

    def __str__(self) -> str:
        return str(self.value)

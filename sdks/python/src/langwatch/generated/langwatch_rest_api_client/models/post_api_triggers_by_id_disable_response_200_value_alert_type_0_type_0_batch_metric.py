from enum import Enum


class PostApiTriggersByIdDisableResponse200ValueAlertType0Type0BatchMetric(str, Enum):
    AVERAGE_SCORE = "average_score"
    JUDGED = "judged"
    PASS_RATE = "pass_rate"
    STOPPED = "stopped"

    def __str__(self) -> str:
        return str(self.value)

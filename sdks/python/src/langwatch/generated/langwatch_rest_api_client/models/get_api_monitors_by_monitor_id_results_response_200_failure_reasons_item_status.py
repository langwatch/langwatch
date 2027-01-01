from enum import Enum


class GetApiMonitorsByMonitorIdResultsResponse200FailureReasonsItemStatus(str, Enum):
    ERROR = "error"
    SKIPPED = "skipped"

    def __str__(self) -> str:
        return str(self.value)

from enum import Enum


class GetApiMonitorsByMonitorIdBatchesResponse200BatchesItemStatus(str, Enum):
    CAPPED = "capped"
    FAILED = "failed"
    JUDGED = "judged"
    LIMITED = "limited"
    RUNNING = "running"

    def __str__(self) -> str:
        return str(self.value)

from enum import Enum


class PostApiMonitorsTestDatasetResponse200RowsItemStatus(str, Enum):
    ERROR = "error"
    PROCESSED = "processed"
    SKIPPED = "skipped"

    def __str__(self) -> str:
        return str(self.value)

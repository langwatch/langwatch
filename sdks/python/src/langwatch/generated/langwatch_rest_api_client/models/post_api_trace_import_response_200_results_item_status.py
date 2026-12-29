from enum import Enum


class PostApiTraceImportResponse200ResultsItemStatus(str, Enum):
    FAILED = "failed"
    IMPORTED = "imported"
    OVER_LIMIT = "over_limit"
    REJECTED = "rejected"

    def __str__(self) -> str:
        return str(self.value)

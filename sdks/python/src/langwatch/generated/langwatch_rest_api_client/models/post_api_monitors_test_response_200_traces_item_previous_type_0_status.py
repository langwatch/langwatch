from enum import Enum


class PostApiMonitorsTestResponse200TracesItemPreviousType0Status(str, Enum):
    ERROR = "error"
    PROCESSED = "processed"
    SKIPPED = "skipped"

    def __str__(self) -> str:
        return str(self.value)

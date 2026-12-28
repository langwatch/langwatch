from enum import Enum


class GetApiInsightsResponse200ItemTone(str, Enum):
    BAD = "bad"
    GOOD = "good"
    WATCH = "watch"

    def __str__(self) -> str:
        return str(self.value)

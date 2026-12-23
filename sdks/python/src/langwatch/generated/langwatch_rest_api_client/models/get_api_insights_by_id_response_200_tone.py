from enum import Enum


class GetApiInsightsByIdResponse200Tone(str, Enum):
    BAD = "bad"
    GOOD = "good"
    WATCH = "watch"

    def __str__(self) -> str:
        return str(self.value)

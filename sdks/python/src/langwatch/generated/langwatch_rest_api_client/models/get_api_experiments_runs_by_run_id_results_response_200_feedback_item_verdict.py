from enum import Enum


class GetApiExperimentsRunsByRunIdResultsResponse200FeedbackItemVerdict(str, Enum):
    DOWN = "down"
    UP = "up"

    def __str__(self) -> str:
        return str(self.value)

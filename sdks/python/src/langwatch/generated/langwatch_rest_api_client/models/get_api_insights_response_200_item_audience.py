from enum import Enum


class GetApiInsightsResponse200ItemAudience(str, Enum):
    PERSON = "person"
    TEAM = "team"

    def __str__(self) -> str:
        return str(self.value)

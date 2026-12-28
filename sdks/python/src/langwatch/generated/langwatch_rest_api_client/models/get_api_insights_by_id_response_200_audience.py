from enum import Enum


class GetApiInsightsByIdResponse200Audience(str, Enum):
    PERSON = "person"
    TEAM = "team"

    def __str__(self) -> str:
        return str(self.value)

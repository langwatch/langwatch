from enum import Enum


class GetApiInsightsByIdResponse200FiledVia(str, Enum):
    CHAT = "chat"
    RUN = "run"

    def __str__(self) -> str:
        return str(self.value)

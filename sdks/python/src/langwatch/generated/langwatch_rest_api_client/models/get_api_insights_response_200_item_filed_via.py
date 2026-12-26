from enum import Enum


class GetApiInsightsResponse200ItemFiledVia(str, Enum):
    CHAT = "chat"
    RUN = "run"

    def __str__(self) -> str:
        return str(self.value)

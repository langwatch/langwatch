from enum import Enum


class GetApiCreditsResponse200AutoTopUpStatus(str, Enum):
    NEVER = "never"
    OFF = "off"
    ON = "on"
    PAUSED = "paused"

    def __str__(self) -> str:
        return str(self.value)

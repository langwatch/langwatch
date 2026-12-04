from enum import Enum


class RotateStaffAccessApiKeyResponse200Action(str, Enum):
    REVOKE = "revoke"
    ROTATE = "rotate"

    def __str__(self) -> str:
        return str(self.value)

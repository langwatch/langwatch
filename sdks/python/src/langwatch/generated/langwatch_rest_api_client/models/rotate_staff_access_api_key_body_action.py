from enum import Enum


class RotateStaffAccessApiKeyBodyAction(str, Enum):
    REVOKE = "revoke"
    ROTATE = "rotate"

    def __str__(self) -> str:
        return str(self.value)

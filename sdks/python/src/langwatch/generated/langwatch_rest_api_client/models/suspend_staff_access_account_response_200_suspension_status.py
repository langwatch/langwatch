from enum import Enum


class SuspendStaffAccessAccountResponse200SuspensionStatus(str, Enum):
    ACTIVE = "active"
    LIFTED = "lifted"
    SUSPENDING = "suspending"

    def __str__(self) -> str:
        return str(self.value)

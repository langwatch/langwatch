from enum import Enum


class SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspensionStatus(str, Enum):
    ACTIVE = "active"
    FAILED = "failed"
    LIFTED = "lifted"
    LIFTING = "lifting"
    SUSPENDING = "suspending"

    def __str__(self) -> str:
        return str(self.value)

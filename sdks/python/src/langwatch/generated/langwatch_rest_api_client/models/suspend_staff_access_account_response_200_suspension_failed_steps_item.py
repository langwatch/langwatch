from enum import Enum


class SuspendStaffAccessAccountResponse200SuspensionFailedStepsItem(str, Enum):
    ACCOUNT = "account"
    API_KEYS = "api_keys"
    AUDIT = "audit"
    HOLD = "hold"
    MEMBERSHIPS = "memberships"
    RUNNERS = "runners"
    TRIGGERS = "triggers"
    VIRTUAL_KEYS = "virtual_keys"

    def __str__(self) -> str:
        return str(self.value)

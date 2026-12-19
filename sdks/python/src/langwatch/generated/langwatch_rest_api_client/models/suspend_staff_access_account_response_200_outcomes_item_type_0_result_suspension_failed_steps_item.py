from enum import Enum


class SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspensionFailedStepsItem(str, Enum):
    ACCOUNT = "account"
    API_KEYS = "api_keys"
    ATTRIBUTED_VIRTUAL_KEYS = "attributed_virtual_keys"
    AUDIT = "audit"
    HOLD = "hold"
    LEGACY_KEYS = "legacy_keys"
    MEMBERSHIPS = "memberships"
    RUNNERS = "runners"
    TRIGGERS = "triggers"
    VIRTUAL_KEYS = "virtual_keys"

    def __str__(self) -> str:
        return str(self.value)

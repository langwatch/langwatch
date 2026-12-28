from enum import Enum


class GetDataPrivacyEffectivePolicyResponse200PiiReadAroundMode(str, Enum):
    COUNT = "count"
    REDACT = "redact"

    def __str__(self) -> str:
        return str(self.value)

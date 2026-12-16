from enum import Enum


class GetDataPrivacyEffectivePolicyResponse200CustomAttributesItemDisposition(str, Enum):
    DROP = "drop"
    RESTRICT = "restrict"

    def __str__(self) -> str:
        return str(self.value)

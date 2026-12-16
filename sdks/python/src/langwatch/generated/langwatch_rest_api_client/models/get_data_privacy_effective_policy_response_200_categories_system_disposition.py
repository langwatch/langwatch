from enum import Enum


class GetDataPrivacyEffectivePolicyResponse200CategoriesSystemDisposition(str, Enum):
    CAPTURE = "capture"
    DROP = "drop"
    RESTRICT = "restrict"

    def __str__(self) -> str:
        return str(self.value)

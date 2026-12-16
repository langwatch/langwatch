from enum import Enum


class GetDataPrivacyEffectivePolicyResponse200PiiSkipCategoriesItem(str, Enum):
    INPUT = "input"
    OUTPUT = "output"
    SYSTEM = "system"
    TOOLS = "tools"

    def __str__(self) -> str:
        return str(self.value)

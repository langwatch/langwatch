from enum import Enum


class GetDataPrivacyEffectivePolicyResponse200PiiReadAroundPatternsItemType1Unit(str, Enum):
    CHARACTERS = "characters"
    LINES = "lines"

    def __str__(self) -> str:
        return str(self.value)

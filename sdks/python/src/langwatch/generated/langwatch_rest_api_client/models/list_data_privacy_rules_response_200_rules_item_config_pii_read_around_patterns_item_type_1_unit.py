from enum import Enum


class ListDataPrivacyRulesResponse200RulesItemConfigPiiReadAroundPatternsItemType1Unit(str, Enum):
    CHARACTERS = "characters"
    LINES = "lines"

    def __str__(self) -> str:
        return str(self.value)

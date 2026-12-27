from enum import Enum


class PostApiMonitorsBacktestBodyPreconditionsItemRule(str, Enum):
    CONTAINS = "contains"
    IS = "is"
    MATCHES_REGEX = "matches_regex"
    NOT_CONTAINS = "not_contains"

    def __str__(self) -> str:
        return str(self.value)

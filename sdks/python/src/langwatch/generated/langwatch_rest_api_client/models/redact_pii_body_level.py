from enum import Enum


class RedactPiiBodyLevel(str, Enum):
    ESSENTIAL = "essential"
    STRICT = "strict"

    def __str__(self) -> str:
        return str(self.value)

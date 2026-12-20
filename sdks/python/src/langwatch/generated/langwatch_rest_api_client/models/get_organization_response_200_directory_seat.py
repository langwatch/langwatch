from enum import Enum


class GetOrganizationResponse200DirectorySeat(str, Enum):
    FULL = "FULL"
    LITE = "LITE"

    def __str__(self) -> str:
        return str(self.value)

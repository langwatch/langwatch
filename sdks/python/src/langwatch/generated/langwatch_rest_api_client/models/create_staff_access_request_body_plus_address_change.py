from enum import Enum


class CreateStaffAccessRequestBodyPlusAddressChange(str, Enum):
    ALLOW = "allow"
    REMOVE = "remove"

    def __str__(self) -> str:
        return str(self.value)

from enum import Enum


class GetInstantEvalAccessResponse200OrganizationSwitch(str, Enum):
    NOT_OFFERED = "not_offered"
    OFF = "off"
    ON = "on"

    def __str__(self) -> str:
        return str(self.value)

from enum import Enum


class RedeemStaffAccessRequestResponse200ScopesItem(str, Enum):
    ACCOUNTSUSPEND = "account:suspend"
    API_KEYROTATE = "api-key:rotate"
    COPYSOURCE = "copy:source"
    COPYTARGET = "copy:target"
    OPSLEASE = "ops:lease"
    OPSREAD = "ops:read"
    ORGCONTENT = "org:content"
    ORGMETADATA = "org:metadata"
    ORGSUPPORT = "org:support"
    SIGNUPBAN_DOMAIN = "signup:ban-domain"

    def __str__(self) -> str:
        return str(self.value)

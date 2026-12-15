from enum import Enum


class RedeemStaffAccessRequestResponse200ScopesItem(str, Enum):
    ACCOUNTSUSPEND = "account:suspend"
    COPYSOURCE = "copy:source"
    COPYTARGET = "copy:target"
    OPSLEASE = "ops:lease"
    OPSREAD = "ops:read"
    ORGCONTENT = "org:content"
    ORGMETADATA = "org:metadata"
    ORGSUPPORT = "org:support"
    PLATFORMFEATURE_FLAG_RULE = "platform:feature-flag-rule"
    SIGNUPALLOW_PLUS_DOMAIN = "signup:allow-plus-domain"
    SIGNUPBAN_DOMAIN = "signup:ban-domain"

    def __str__(self) -> str:
        return str(self.value)

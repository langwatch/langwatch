from enum import Enum


class ListDataPrivacyRulesResponse200RulesItemConfigPiiReadAroundPatternsItemType0Named(str, Enum):
    CONTACT_PERSON = "contact_person"
    FULL_NAME = "full_name"
    GREETING = "greeting"
    INITIALS = "initials"
    MAIL_HEADER = "mail_header"
    SIGN_OFF = "sign_off"

    def __str__(self) -> str:
        return str(self.value)

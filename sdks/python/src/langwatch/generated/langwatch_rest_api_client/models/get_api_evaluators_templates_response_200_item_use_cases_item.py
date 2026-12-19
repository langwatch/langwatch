from enum import Enum


class GetApiEvaluatorsTemplatesResponse200ItemUseCasesItem(str, Enum):
    BACK_OFFICE = "back_office"
    CODING = "coding"
    COPILOT = "copilot"
    FINANCIAL = "financial"
    KNOWLEDGE = "knowledge"
    SALES = "sales"
    SUPPORT = "support"
    VOICE = "voice"

    def __str__(self) -> str:
        return str(self.value)

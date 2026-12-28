from enum import Enum


class PatchApiGatewayV1VirtualKeysByIdBodyConfigTraceContent(str, Enum):
    CONTENT = "content"
    STRUCTURAL = "structural"

    def __str__(self) -> str:
        return str(self.value)

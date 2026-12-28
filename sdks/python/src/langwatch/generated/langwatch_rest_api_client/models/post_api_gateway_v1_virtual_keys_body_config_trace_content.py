from enum import Enum


class PostApiGatewayV1VirtualKeysBodyConfigTraceContent(str, Enum):
    CONTENT = "content"
    STRUCTURAL = "structural"

    def __str__(self) -> str:
        return str(self.value)

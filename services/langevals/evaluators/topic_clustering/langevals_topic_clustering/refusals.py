"""Model provider failures that every later call with the same settings repeats."""

import re
from typing import Optional

import litellm

from langevals_core.egress import EgressDestinationRefusedError
from langevals_core.litellm_patch import RequestEndpointWithoutKeyError

# litellm raises a key it could not find as a server, connection or generic API
# error with the provider's own wording, never as one type of its own. Bedrock
# with no AWS credentials says "Unable to locate credentials" or, on chat, fails
# reading the access key of credentials boto never found.
_MISSING_KEY = re.compile(
    r"missing (?:\w+ )?(?:credentials|api key)"
    r"|unable to locate credentials"
    r"|'NoneType' object has no attribute 'access_key'",
    re.IGNORECASE,
)
# The 403 of OpenAI and Azure, of Anthropic, of Bedrock without the IAM right, and of Vertex.
_MODEL_ACCESS = re.compile(
    r"access to (?:the |this )?model"
    r"|model_not_found"
    r"|not authorized to perform: bedrock:InvokeModel"
    r"|permission '?aiplatform\.endpoints\.predict'? denied",
    re.IGNORECASE,
)
_MISSING_KEY_TYPES = (
    litellm.exceptions.AuthenticationError,
    litellm.exceptions.InternalServerError,
    litellm.exceptions.APIConnectionError,
    litellm.exceptions.APIError,
)


def causes(error: BaseException):
    """The error and the errors it was raised from or while handling."""
    seen: set[int] = set()
    current: Optional[BaseException] = error
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        yield current
        current = current.__cause__ or current.__context__


def is_missing_key(error: BaseException) -> bool:
    """True when no API key was found for the provider, or none came with a request's endpoint."""
    return any(
        isinstance(cause, RequestEndpointWithoutKeyError)
        or (isinstance(cause, _MISSING_KEY_TYPES) and _MISSING_KEY.search(str(cause)))
        for cause in causes(error)
    )


def is_auth_refusal(error: BaseException) -> bool:
    """True when the provider has no key or refused the one it was given."""
    return is_missing_key(error) or any(
        isinstance(cause, litellm.exceptions.AuthenticationError)
        for cause in causes(error)
    )


def is_model_unavailable(error: BaseException) -> bool:
    """True when the provider shut the model down, or offers it to other keys than this one.

    A retired model is a 404. One this key may not use is a 403 in the provider's own words,
    and a 403 in other words is retried as any other failure.
    """
    return any(
        isinstance(cause, litellm.exceptions.NotFoundError)
        or (
            isinstance(cause, litellm.exceptions.PermissionDeniedError)
            and _MODEL_ACCESS.search(str(cause))
        )
        for cause in causes(error)
    )


def is_endpoint_refusal(error: BaseException) -> bool:
    """True when the outbound policy refused the model endpoint before anything was sent.

    A name that did not resolve may resolve on the next attempt, so it is not one.
    """
    return any(
        isinstance(cause, EgressDestinationRefusedError) and cause.code != "unresolvable_host"
        for cause in causes(error)
    )


def is_refusal(error: BaseException) -> bool:
    """True for a failure every retry with the same settings repeats: a key, endpoint or model refused."""
    return is_auth_refusal(error) or is_endpoint_refusal(error) or is_model_unavailable(error)

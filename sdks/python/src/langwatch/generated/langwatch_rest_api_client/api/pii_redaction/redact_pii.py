from typing import Any, cast

import httpx

from ... import errors
from ...client import AuthenticatedClient, Client
from ...models.redact_pii_body import RedactPiiBody
from ...models.redact_pii_response_200 import RedactPiiResponse200
from ...types import Response, safe_http_status


def _get_kwargs(
    *,
    body: RedactPiiBody,
) -> dict[str, Any]:
    headers: dict[str, Any] = {}

    _kwargs: dict[str, Any] = {
        "method": "post",
        "url": "/api/v1/pii/redact",
    }

    _kwargs["json"] = body.to_dict()

    headers["Content-Type"] = "application/json"

    _kwargs["headers"] = headers
    return _kwargs


def _parse_response(
    *, client: AuthenticatedClient | Client, response: httpx.Response
) -> Any | RedactPiiResponse200 | None:
    if response.status_code == 200:
        response_200 = RedactPiiResponse200.from_dict(response.json())

        return response_200

    if response.status_code == 400:
        response_400 = cast(Any, None)
        return response_400

    if response.status_code == 402:
        response_402 = cast(Any, None)
        return response_402

    if response.status_code == 403:
        response_403 = cast(Any, None)
        return response_403

    if response.status_code == 502:
        response_502 = cast(Any, None)
        return response_502

    if response.status_code == 503:
        response_503 = cast(Any, None)
        return response_503

    if client.raise_on_unexpected_status:
        raise errors.UnexpectedStatus(response.status_code, response.content)
    else:
        return None


def _build_response(
    *, client: AuthenticatedClient | Client, response: httpx.Response
) -> Response[Any | RedactPiiResponse200]:
    # LangWatch override: use safe_http_status to tolerate non-IANA status codes
    # (Cloudflare 520-527, AWS WAF 561, etc). Upstream still crashes here.
    # Tracked upstream: https://github.com/openapi-generators/openapi-python-client/pull/1407
    return Response(
        status_code=safe_http_status(response.status_code),
        content=response.content,
        headers=response.headers,
        parsed=_parse_response(client=client, response=response),
    )


def sync_detailed(
    *,
    client: AuthenticatedClient,
    body: RedactPiiBody,
) -> Response[Any | RedactPiiResponse200]:
    """Redact PII

     Replace the PII in texts, or in chat messages, with numbered placeholders such as [NAME_1] and
    [EMAIL_1], and get back the mapping that restores them. The same value gets the same placeholder
    everywhere in the request; send the mapping of an earlier call to keep its numbers. For messages,
    message text and tool call arguments are redacted, and roles, ids and every other field come back as
    sent. Runs on the LangWatch PII redaction model only, with no fallback to another detector. Needs a
    paid plan on Cloud, billed per character like Strict trace redaction. Texts over 8,000 characters
    are cut into pieces that run in parallel. LangWatch does not store the texts or the mapping. Restore
    by replacing each placeholder with its value from the mapping.

    Args:
        body (RedactPiiBody):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Response[Any | RedactPiiResponse200]
    """

    kwargs = _get_kwargs(
        body=body,
    )

    response = client.get_httpx_client().request(
        **kwargs,
    )

    return _build_response(client=client, response=response)


def sync(
    *,
    client: AuthenticatedClient,
    body: RedactPiiBody,
) -> Any | RedactPiiResponse200 | None:
    """Redact PII

     Replace the PII in texts, or in chat messages, with numbered placeholders such as [NAME_1] and
    [EMAIL_1], and get back the mapping that restores them. The same value gets the same placeholder
    everywhere in the request; send the mapping of an earlier call to keep its numbers. For messages,
    message text and tool call arguments are redacted, and roles, ids and every other field come back as
    sent. Runs on the LangWatch PII redaction model only, with no fallback to another detector. Needs a
    paid plan on Cloud, billed per character like Strict trace redaction. Texts over 8,000 characters
    are cut into pieces that run in parallel. LangWatch does not store the texts or the mapping. Restore
    by replacing each placeholder with its value from the mapping.

    Args:
        body (RedactPiiBody):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Any | RedactPiiResponse200
    """

    return sync_detailed(
        client=client,
        body=body,
    ).parsed


async def asyncio_detailed(
    *,
    client: AuthenticatedClient,
    body: RedactPiiBody,
) -> Response[Any | RedactPiiResponse200]:
    """Redact PII

     Replace the PII in texts, or in chat messages, with numbered placeholders such as [NAME_1] and
    [EMAIL_1], and get back the mapping that restores them. The same value gets the same placeholder
    everywhere in the request; send the mapping of an earlier call to keep its numbers. For messages,
    message text and tool call arguments are redacted, and roles, ids and every other field come back as
    sent. Runs on the LangWatch PII redaction model only, with no fallback to another detector. Needs a
    paid plan on Cloud, billed per character like Strict trace redaction. Texts over 8,000 characters
    are cut into pieces that run in parallel. LangWatch does not store the texts or the mapping. Restore
    by replacing each placeholder with its value from the mapping.

    Args:
        body (RedactPiiBody):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Response[Any | RedactPiiResponse200]
    """

    kwargs = _get_kwargs(
        body=body,
    )

    response = await client.get_async_httpx_client().request(**kwargs)

    return _build_response(client=client, response=response)


async def asyncio(
    *,
    client: AuthenticatedClient,
    body: RedactPiiBody,
) -> Any | RedactPiiResponse200 | None:
    """Redact PII

     Replace the PII in texts, or in chat messages, with numbered placeholders such as [NAME_1] and
    [EMAIL_1], and get back the mapping that restores them. The same value gets the same placeholder
    everywhere in the request; send the mapping of an earlier call to keep its numbers. For messages,
    message text and tool call arguments are redacted, and roles, ids and every other field come back as
    sent. Runs on the LangWatch PII redaction model only, with no fallback to another detector. Needs a
    paid plan on Cloud, billed per character like Strict trace redaction. Texts over 8,000 characters
    are cut into pieces that run in parallel. LangWatch does not store the texts or the mapping. Restore
    by replacing each placeholder with its value from the mapping.

    Args:
        body (RedactPiiBody):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Any | RedactPiiResponse200
    """

    return (
        await asyncio_detailed(
            client=client,
            body=body,
        )
    ).parsed

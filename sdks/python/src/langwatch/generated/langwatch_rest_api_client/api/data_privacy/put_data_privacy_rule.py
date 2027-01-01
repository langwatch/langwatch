from typing import Any, cast

import httpx

from ... import errors
from ...client import AuthenticatedClient, Client
from ...models.put_data_privacy_rule_body import PutDataPrivacyRuleBody
from ...models.put_data_privacy_rule_response_200 import PutDataPrivacyRuleResponse200
from ...types import Response, safe_http_status


def _get_kwargs(
    *,
    body: PutDataPrivacyRuleBody,
) -> dict[str, Any]:
    headers: dict[str, Any] = {}

    _kwargs: dict[str, Any] = {
        "method": "put",
        "url": "/api/v1/data-privacy/rules",
    }

    _kwargs["json"] = body.to_dict()

    headers["Content-Type"] = "application/json"

    _kwargs["headers"] = headers
    return _kwargs


def _parse_response(
    *, client: AuthenticatedClient | Client, response: httpx.Response
) -> Any | PutDataPrivacyRuleResponse200 | None:
    if response.status_code == 200:
        response_200 = PutDataPrivacyRuleResponse200.from_dict(response.json())

        return response_200

    if response.status_code == 402:
        response_402 = cast(Any, None)
        return response_402

    if client.raise_on_unexpected_status:
        raise errors.UnexpectedStatus(response.status_code, response.content)
    else:
        return None


def _build_response(
    *, client: AuthenticatedClient | Client, response: httpx.Response
) -> Response[Any | PutDataPrivacyRuleResponse200]:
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
    body: PutDataPrivacyRuleBody,
) -> Response[Any | PutDataPrivacyRuleResponse200]:
    """Write the rule at one target of the organization. A target is a scope plus personalOnly: an
    organization or department holds a shared rule and a separate personal-only rule for personal
    projects, and the write replaces only the rule with the same scope and personalOnly value. An
    organization or department rule needs organization:manage, a team rule team:manage on that team, a
    project rule project:manage on that project. A control the rule leaves out is inherited from the
    next rule in the cascade. A key cannot add an API key to an audience.

    Args:
        body (PutDataPrivacyRuleBody):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Response[Any | PutDataPrivacyRuleResponse200]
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
    body: PutDataPrivacyRuleBody,
) -> Any | PutDataPrivacyRuleResponse200 | None:
    """Write the rule at one target of the organization. A target is a scope plus personalOnly: an
    organization or department holds a shared rule and a separate personal-only rule for personal
    projects, and the write replaces only the rule with the same scope and personalOnly value. An
    organization or department rule needs organization:manage, a team rule team:manage on that team, a
    project rule project:manage on that project. A control the rule leaves out is inherited from the
    next rule in the cascade. A key cannot add an API key to an audience.

    Args:
        body (PutDataPrivacyRuleBody):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Any | PutDataPrivacyRuleResponse200
    """

    return sync_detailed(
        client=client,
        body=body,
    ).parsed


async def asyncio_detailed(
    *,
    client: AuthenticatedClient,
    body: PutDataPrivacyRuleBody,
) -> Response[Any | PutDataPrivacyRuleResponse200]:
    """Write the rule at one target of the organization. A target is a scope plus personalOnly: an
    organization or department holds a shared rule and a separate personal-only rule for personal
    projects, and the write replaces only the rule with the same scope and personalOnly value. An
    organization or department rule needs organization:manage, a team rule team:manage on that team, a
    project rule project:manage on that project. A control the rule leaves out is inherited from the
    next rule in the cascade. A key cannot add an API key to an audience.

    Args:
        body (PutDataPrivacyRuleBody):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Response[Any | PutDataPrivacyRuleResponse200]
    """

    kwargs = _get_kwargs(
        body=body,
    )

    response = await client.get_async_httpx_client().request(**kwargs)

    return _build_response(client=client, response=response)


async def asyncio(
    *,
    client: AuthenticatedClient,
    body: PutDataPrivacyRuleBody,
) -> Any | PutDataPrivacyRuleResponse200 | None:
    """Write the rule at one target of the organization. A target is a scope plus personalOnly: an
    organization or department holds a shared rule and a separate personal-only rule for personal
    projects, and the write replaces only the rule with the same scope and personalOnly value. An
    organization or department rule needs organization:manage, a team rule team:manage on that team, a
    project rule project:manage on that project. A control the rule leaves out is inherited from the
    next rule in the cascade. A key cannot add an API key to an audience.

    Args:
        body (PutDataPrivacyRuleBody):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Any | PutDataPrivacyRuleResponse200
    """

    return (
        await asyncio_detailed(
            client=client,
            body=body,
        )
    ).parsed

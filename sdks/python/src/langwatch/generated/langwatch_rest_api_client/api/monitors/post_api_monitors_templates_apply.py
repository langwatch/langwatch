from typing import Any

import httpx

from ... import errors
from ...client import AuthenticatedClient, Client
from ...models.post_api_monitors_templates_apply_body import PostApiMonitorsTemplatesApplyBody
from ...models.post_api_monitors_templates_apply_response_201 import PostApiMonitorsTemplatesApplyResponse201
from ...models.post_api_monitors_templates_apply_response_422 import PostApiMonitorsTemplatesApplyResponse422
from ...types import Response, safe_http_status


def _get_kwargs(
    *,
    body: PostApiMonitorsTemplatesApplyBody,
) -> dict[str, Any]:
    headers: dict[str, Any] = {}

    _kwargs: dict[str, Any] = {
        "method": "post",
        "url": "/api/v1/monitors/templates/apply",
    }

    _kwargs["json"] = body.to_dict()

    headers["Content-Type"] = "application/json"

    _kwargs["headers"] = headers
    return _kwargs


def _parse_response(
    *, client: AuthenticatedClient | Client, response: httpx.Response
) -> PostApiMonitorsTemplatesApplyResponse201 | PostApiMonitorsTemplatesApplyResponse422 | None:
    if response.status_code == 201:
        response_201 = PostApiMonitorsTemplatesApplyResponse201.from_dict(response.json())

        return response_201

    if response.status_code == 422:
        response_422 = PostApiMonitorsTemplatesApplyResponse422.from_dict(response.json())

        return response_422

    if client.raise_on_unexpected_status:
        raise errors.UnexpectedStatus(response.status_code, response.content)
    else:
        return None


def _build_response(
    *, client: AuthenticatedClient | Client, response: httpx.Response
) -> Response[PostApiMonitorsTemplatesApplyResponse201 | PostApiMonitorsTemplatesApplyResponse422]:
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
    body: PostApiMonitorsTemplatesApplyBody,
) -> Response[PostApiMonitorsTemplatesApplyResponse201 | PostApiMonitorsTemplatesApplyResponse422]:
    """Turn on templates

     Turn evaluator templates on: each becomes an evaluator and an online evaluation running on every
    match with a 1 USD daily cap. Every template is checked first, so a refusal in the checks creates
    nothing; a refusal while creating tries to remove what the request already turned on, best effort,
    and logs anything left. A template that reads a span needs `span`; without it the request answers
    422 monitor_template_needs_span. A model in `models` that its provider shut down is refused with 422
    model_shut_down.

    Args:
        body (PostApiMonitorsTemplatesApplyBody):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Response[PostApiMonitorsTemplatesApplyResponse201 | PostApiMonitorsTemplatesApplyResponse422]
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
    body: PostApiMonitorsTemplatesApplyBody,
) -> PostApiMonitorsTemplatesApplyResponse201 | PostApiMonitorsTemplatesApplyResponse422 | None:
    """Turn on templates

     Turn evaluator templates on: each becomes an evaluator and an online evaluation running on every
    match with a 1 USD daily cap. Every template is checked first, so a refusal in the checks creates
    nothing; a refusal while creating tries to remove what the request already turned on, best effort,
    and logs anything left. A template that reads a span needs `span`; without it the request answers
    422 monitor_template_needs_span. A model in `models` that its provider shut down is refused with 422
    model_shut_down.

    Args:
        body (PostApiMonitorsTemplatesApplyBody):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        PostApiMonitorsTemplatesApplyResponse201 | PostApiMonitorsTemplatesApplyResponse422
    """

    return sync_detailed(
        client=client,
        body=body,
    ).parsed


async def asyncio_detailed(
    *,
    client: AuthenticatedClient,
    body: PostApiMonitorsTemplatesApplyBody,
) -> Response[PostApiMonitorsTemplatesApplyResponse201 | PostApiMonitorsTemplatesApplyResponse422]:
    """Turn on templates

     Turn evaluator templates on: each becomes an evaluator and an online evaluation running on every
    match with a 1 USD daily cap. Every template is checked first, so a refusal in the checks creates
    nothing; a refusal while creating tries to remove what the request already turned on, best effort,
    and logs anything left. A template that reads a span needs `span`; without it the request answers
    422 monitor_template_needs_span. A model in `models` that its provider shut down is refused with 422
    model_shut_down.

    Args:
        body (PostApiMonitorsTemplatesApplyBody):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Response[PostApiMonitorsTemplatesApplyResponse201 | PostApiMonitorsTemplatesApplyResponse422]
    """

    kwargs = _get_kwargs(
        body=body,
    )

    response = await client.get_async_httpx_client().request(**kwargs)

    return _build_response(client=client, response=response)


async def asyncio(
    *,
    client: AuthenticatedClient,
    body: PostApiMonitorsTemplatesApplyBody,
) -> PostApiMonitorsTemplatesApplyResponse201 | PostApiMonitorsTemplatesApplyResponse422 | None:
    """Turn on templates

     Turn evaluator templates on: each becomes an evaluator and an online evaluation running on every
    match with a 1 USD daily cap. Every template is checked first, so a refusal in the checks creates
    nothing; a refusal while creating tries to remove what the request already turned on, best effort,
    and logs anything left. A template that reads a span needs `span`; without it the request answers
    422 monitor_template_needs_span. A model in `models` that its provider shut down is refused with 422
    model_shut_down.

    Args:
        body (PostApiMonitorsTemplatesApplyBody):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        PostApiMonitorsTemplatesApplyResponse201 | PostApiMonitorsTemplatesApplyResponse422
    """

    return (
        await asyncio_detailed(
            client=client,
            body=body,
        )
    ).parsed

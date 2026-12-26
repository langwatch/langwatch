from typing import Any

import httpx

from ... import errors
from ...client import AuthenticatedClient, Client
from ...models.post_api_monitors_estimate_body import PostApiMonitorsEstimateBody
from ...models.post_api_monitors_estimate_response_200_type_0 import PostApiMonitorsEstimateResponse200Type0
from ...models.post_api_monitors_estimate_response_200_type_1 import PostApiMonitorsEstimateResponse200Type1
from ...types import Response, safe_http_status


def _get_kwargs(
    *,
    body: PostApiMonitorsEstimateBody,
) -> dict[str, Any]:
    headers: dict[str, Any] = {}

    _kwargs: dict[str, Any] = {
        "method": "post",
        "url": "/api/v1/monitors/estimate",
    }

    _kwargs["json"] = body.to_dict()

    headers["Content-Type"] = "application/json"

    _kwargs["headers"] = headers
    return _kwargs


def _parse_response(
    *, client: AuthenticatedClient | Client, response: httpx.Response
) -> PostApiMonitorsEstimateResponse200Type0 | PostApiMonitorsEstimateResponse200Type1 | None:
    if response.status_code == 200:

        def _parse_response_200(
            data: object,
        ) -> PostApiMonitorsEstimateResponse200Type0 | PostApiMonitorsEstimateResponse200Type1:
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                response_200_type_0 = PostApiMonitorsEstimateResponse200Type0.from_dict(data)

                return response_200_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            if not isinstance(data, dict):
                raise TypeError()
            response_200_type_1 = PostApiMonitorsEstimateResponse200Type1.from_dict(data)

            return response_200_type_1

        response_200 = _parse_response_200(response.json())

        return response_200

    if client.raise_on_unexpected_status:
        raise errors.UnexpectedStatus(response.status_code, response.content)
    else:
        return None


def _build_response(
    *, client: AuthenticatedClient | Client, response: httpx.Response
) -> Response[PostApiMonitorsEstimateResponse200Type0 | PostApiMonitorsEstimateResponse200Type1]:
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
    body: PostApiMonitorsEstimateBody,
) -> Response[PostApiMonitorsEstimateResponse200Type0 | PostApiMonitorsEstimateResponse200Type1]:
    """Count what a query matches

     Count what a draft online evaluation matches a day and what judging it costs, before saving it.
    Counts the last 7 days, or the last day when the project sends over 100,000 traces a day;
    `isAtLeast` marks a count that stopped at its limit. `preconditions` counts only the matches that
    also meet the monitor's own conditions, as a run checks them; a batch ignores them. An invalid query
    answers 200 with `valid: false` and its issues. No trace content is returned. Answers are cached for
    5 minutes and count against the project's LangWatchQL rate limit.

    Args:
        body (PostApiMonitorsEstimateBody):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Response[PostApiMonitorsEstimateResponse200Type0 | PostApiMonitorsEstimateResponse200Type1]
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
    body: PostApiMonitorsEstimateBody,
) -> PostApiMonitorsEstimateResponse200Type0 | PostApiMonitorsEstimateResponse200Type1 | None:
    """Count what a query matches

     Count what a draft online evaluation matches a day and what judging it costs, before saving it.
    Counts the last 7 days, or the last day when the project sends over 100,000 traces a day;
    `isAtLeast` marks a count that stopped at its limit. `preconditions` counts only the matches that
    also meet the monitor's own conditions, as a run checks them; a batch ignores them. An invalid query
    answers 200 with `valid: false` and its issues. No trace content is returned. Answers are cached for
    5 minutes and count against the project's LangWatchQL rate limit.

    Args:
        body (PostApiMonitorsEstimateBody):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        PostApiMonitorsEstimateResponse200Type0 | PostApiMonitorsEstimateResponse200Type1
    """

    return sync_detailed(
        client=client,
        body=body,
    ).parsed


async def asyncio_detailed(
    *,
    client: AuthenticatedClient,
    body: PostApiMonitorsEstimateBody,
) -> Response[PostApiMonitorsEstimateResponse200Type0 | PostApiMonitorsEstimateResponse200Type1]:
    """Count what a query matches

     Count what a draft online evaluation matches a day and what judging it costs, before saving it.
    Counts the last 7 days, or the last day when the project sends over 100,000 traces a day;
    `isAtLeast` marks a count that stopped at its limit. `preconditions` counts only the matches that
    also meet the monitor's own conditions, as a run checks them; a batch ignores them. An invalid query
    answers 200 with `valid: false` and its issues. No trace content is returned. Answers are cached for
    5 minutes and count against the project's LangWatchQL rate limit.

    Args:
        body (PostApiMonitorsEstimateBody):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Response[PostApiMonitorsEstimateResponse200Type0 | PostApiMonitorsEstimateResponse200Type1]
    """

    kwargs = _get_kwargs(
        body=body,
    )

    response = await client.get_async_httpx_client().request(**kwargs)

    return _build_response(client=client, response=response)


async def asyncio(
    *,
    client: AuthenticatedClient,
    body: PostApiMonitorsEstimateBody,
) -> PostApiMonitorsEstimateResponse200Type0 | PostApiMonitorsEstimateResponse200Type1 | None:
    """Count what a query matches

     Count what a draft online evaluation matches a day and what judging it costs, before saving it.
    Counts the last 7 days, or the last day when the project sends over 100,000 traces a day;
    `isAtLeast` marks a count that stopped at its limit. `preconditions` counts only the matches that
    also meet the monitor's own conditions, as a run checks them; a batch ignores them. An invalid query
    answers 200 with `valid: false` and its issues. No trace content is returned. Answers are cached for
    5 minutes and count against the project's LangWatchQL rate limit.

    Args:
        body (PostApiMonitorsEstimateBody):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        PostApiMonitorsEstimateResponse200Type0 | PostApiMonitorsEstimateResponse200Type1
    """

    return (
        await asyncio_detailed(
            client=client,
            body=body,
        )
    ).parsed

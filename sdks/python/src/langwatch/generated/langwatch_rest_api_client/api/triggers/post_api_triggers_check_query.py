from typing import Any

import httpx

from ... import errors
from ...client import AuthenticatedClient, Client
from ...models.post_api_triggers_check_query_body import PostApiTriggersCheckQueryBody
from ...models.post_api_triggers_check_query_response_200_type_0 import PostApiTriggersCheckQueryResponse200Type0
from ...models.post_api_triggers_check_query_response_200_type_1 import PostApiTriggersCheckQueryResponse200Type1
from ...types import Response, safe_http_status


def _get_kwargs(
    *,
    body: PostApiTriggersCheckQueryBody,
) -> dict[str, Any]:
    headers: dict[str, Any] = {}

    _kwargs: dict[str, Any] = {
        "method": "post",
        "url": "/api/v1/triggers/check-query",
    }

    _kwargs["json"] = body.to_dict()

    headers["Content-Type"] = "application/json"

    _kwargs["headers"] = headers
    return _kwargs


def _parse_response(
    *, client: AuthenticatedClient | Client, response: httpx.Response
) -> PostApiTriggersCheckQueryResponse200Type0 | PostApiTriggersCheckQueryResponse200Type1 | None:
    if response.status_code == 200:

        def _parse_response_200(
            data: object,
        ) -> PostApiTriggersCheckQueryResponse200Type0 | PostApiTriggersCheckQueryResponse200Type1:
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                response_200_type_0 = PostApiTriggersCheckQueryResponse200Type0.from_dict(data)

                return response_200_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            if not isinstance(data, dict):
                raise TypeError()
            response_200_type_1 = PostApiTriggersCheckQueryResponse200Type1.from_dict(data)

            return response_200_type_1

        response_200 = _parse_response_200(response.json())

        return response_200

    if client.raise_on_unexpected_status:
        raise errors.UnexpectedStatus(response.status_code, response.content)
    else:
        return None


def _build_response(
    *, client: AuthenticatedClient | Client, response: httpx.Response
) -> Response[PostApiTriggersCheckQueryResponse200Type0 | PostApiTriggersCheckQueryResponse200Type1]:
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
    body: PostApiTriggersCheckQueryBody,
) -> Response[PostApiTriggersCheckQueryResponse200Type0 | PostApiTriggersCheckQueryResponse200Type1]:
    """Check an automation's query

     Check a query before an automation is saved with it: whether a save would accept it, what it reads,
    and the ids of the newest 5 traces it matched in the last 7 days. A query a save would refuse
    answers 200 with `valid: false` and its issues. Listing the traces also needs `analytics:view`, and
    `evaluations:view` for a query on evaluations: without them `matches` is null and
    `matchesUnavailable` is `permission`. How many automations the project may have is asked only at the
    save. No trace content is returned, nothing is saved and no automation fires. It runs as the API key
    and counts against the project's LangWatchQL rate limit.

    Args:
        body (PostApiTriggersCheckQueryBody):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Response[PostApiTriggersCheckQueryResponse200Type0 | PostApiTriggersCheckQueryResponse200Type1]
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
    body: PostApiTriggersCheckQueryBody,
) -> PostApiTriggersCheckQueryResponse200Type0 | PostApiTriggersCheckQueryResponse200Type1 | None:
    """Check an automation's query

     Check a query before an automation is saved with it: whether a save would accept it, what it reads,
    and the ids of the newest 5 traces it matched in the last 7 days. A query a save would refuse
    answers 200 with `valid: false` and its issues. Listing the traces also needs `analytics:view`, and
    `evaluations:view` for a query on evaluations: without them `matches` is null and
    `matchesUnavailable` is `permission`. How many automations the project may have is asked only at the
    save. No trace content is returned, nothing is saved and no automation fires. It runs as the API key
    and counts against the project's LangWatchQL rate limit.

    Args:
        body (PostApiTriggersCheckQueryBody):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        PostApiTriggersCheckQueryResponse200Type0 | PostApiTriggersCheckQueryResponse200Type1
    """

    return sync_detailed(
        client=client,
        body=body,
    ).parsed


async def asyncio_detailed(
    *,
    client: AuthenticatedClient,
    body: PostApiTriggersCheckQueryBody,
) -> Response[PostApiTriggersCheckQueryResponse200Type0 | PostApiTriggersCheckQueryResponse200Type1]:
    """Check an automation's query

     Check a query before an automation is saved with it: whether a save would accept it, what it reads,
    and the ids of the newest 5 traces it matched in the last 7 days. A query a save would refuse
    answers 200 with `valid: false` and its issues. Listing the traces also needs `analytics:view`, and
    `evaluations:view` for a query on evaluations: without them `matches` is null and
    `matchesUnavailable` is `permission`. How many automations the project may have is asked only at the
    save. No trace content is returned, nothing is saved and no automation fires. It runs as the API key
    and counts against the project's LangWatchQL rate limit.

    Args:
        body (PostApiTriggersCheckQueryBody):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Response[PostApiTriggersCheckQueryResponse200Type0 | PostApiTriggersCheckQueryResponse200Type1]
    """

    kwargs = _get_kwargs(
        body=body,
    )

    response = await client.get_async_httpx_client().request(**kwargs)

    return _build_response(client=client, response=response)


async def asyncio(
    *,
    client: AuthenticatedClient,
    body: PostApiTriggersCheckQueryBody,
) -> PostApiTriggersCheckQueryResponse200Type0 | PostApiTriggersCheckQueryResponse200Type1 | None:
    """Check an automation's query

     Check a query before an automation is saved with it: whether a save would accept it, what it reads,
    and the ids of the newest 5 traces it matched in the last 7 days. A query a save would refuse
    answers 200 with `valid: false` and its issues. Listing the traces also needs `analytics:view`, and
    `evaluations:view` for a query on evaluations: without them `matches` is null and
    `matchesUnavailable` is `permission`. How many automations the project may have is asked only at the
    save. No trace content is returned, nothing is saved and no automation fires. It runs as the API key
    and counts against the project's LangWatchQL rate limit.

    Args:
        body (PostApiTriggersCheckQueryBody):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        PostApiTriggersCheckQueryResponse200Type0 | PostApiTriggersCheckQueryResponse200Type1
    """

    return (
        await asyncio_detailed(
            client=client,
            body=body,
        )
    ).parsed

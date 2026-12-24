from typing import Any

import httpx

from ... import errors
from ...client import AuthenticatedClient, Client
from ...models.post_api_monitors_describe_query_body import PostApiMonitorsDescribeQueryBody
from ...models.post_api_monitors_describe_query_response_200_type_0 import PostApiMonitorsDescribeQueryResponse200Type0
from ...models.post_api_monitors_describe_query_response_200_type_1 import PostApiMonitorsDescribeQueryResponse200Type1
from ...types import Response, safe_http_status


def _get_kwargs(
    *,
    body: PostApiMonitorsDescribeQueryBody,
) -> dict[str, Any]:
    headers: dict[str, Any] = {}

    _kwargs: dict[str, Any] = {
        "method": "post",
        "url": "/api/v1/monitors/describe-query",
    }

    _kwargs["json"] = body.to_dict()

    headers["Content-Type"] = "application/json"

    _kwargs["headers"] = headers
    return _kwargs


def _parse_response(
    *, client: AuthenticatedClient | Client, response: httpx.Response
) -> PostApiMonitorsDescribeQueryResponse200Type0 | PostApiMonitorsDescribeQueryResponse200Type1 | None:
    if response.status_code == 200:

        def _parse_response_200(
            data: object,
        ) -> PostApiMonitorsDescribeQueryResponse200Type0 | PostApiMonitorsDescribeQueryResponse200Type1:
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                response_200_type_0 = PostApiMonitorsDescribeQueryResponse200Type0.from_dict(data)

                return response_200_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            if not isinstance(data, dict):
                raise TypeError()
            response_200_type_1 = PostApiMonitorsDescribeQueryResponse200Type1.from_dict(data)

            return response_200_type_1

        response_200 = _parse_response_200(response.json())

        return response_200

    if client.raise_on_unexpected_status:
        raise errors.UnexpectedStatus(response.status_code, response.content)
    else:
        return None


def _build_response(
    *, client: AuthenticatedClient | Client, response: httpx.Response
) -> Response[PostApiMonitorsDescribeQueryResponse200Type0 | PostApiMonitorsDescribeQueryResponse200Type1]:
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
    body: PostApiMonitorsDescribeQueryBody,
) -> Response[PostApiMonitorsDescribeQueryResponse200Type0 | PostApiMonitorsDescribeQueryResponse200Type1]:
    """Check a query

     Check a query before saving it: whether an online evaluation at this level can run it, where each
    condition is decided and which variables it gives the judge. An invalid query answers 200 with
    `valid: false` and every issue, with the line and column when known. Nothing is saved or run. Count
    what it matches with POST /api/v1/monitors/estimate.

    Args:
        body (PostApiMonitorsDescribeQueryBody):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Response[PostApiMonitorsDescribeQueryResponse200Type0 | PostApiMonitorsDescribeQueryResponse200Type1]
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
    body: PostApiMonitorsDescribeQueryBody,
) -> PostApiMonitorsDescribeQueryResponse200Type0 | PostApiMonitorsDescribeQueryResponse200Type1 | None:
    """Check a query

     Check a query before saving it: whether an online evaluation at this level can run it, where each
    condition is decided and which variables it gives the judge. An invalid query answers 200 with
    `valid: false` and every issue, with the line and column when known. Nothing is saved or run. Count
    what it matches with POST /api/v1/monitors/estimate.

    Args:
        body (PostApiMonitorsDescribeQueryBody):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        PostApiMonitorsDescribeQueryResponse200Type0 | PostApiMonitorsDescribeQueryResponse200Type1
    """

    return sync_detailed(
        client=client,
        body=body,
    ).parsed


async def asyncio_detailed(
    *,
    client: AuthenticatedClient,
    body: PostApiMonitorsDescribeQueryBody,
) -> Response[PostApiMonitorsDescribeQueryResponse200Type0 | PostApiMonitorsDescribeQueryResponse200Type1]:
    """Check a query

     Check a query before saving it: whether an online evaluation at this level can run it, where each
    condition is decided and which variables it gives the judge. An invalid query answers 200 with
    `valid: false` and every issue, with the line and column when known. Nothing is saved or run. Count
    what it matches with POST /api/v1/monitors/estimate.

    Args:
        body (PostApiMonitorsDescribeQueryBody):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Response[PostApiMonitorsDescribeQueryResponse200Type0 | PostApiMonitorsDescribeQueryResponse200Type1]
    """

    kwargs = _get_kwargs(
        body=body,
    )

    response = await client.get_async_httpx_client().request(**kwargs)

    return _build_response(client=client, response=response)


async def asyncio(
    *,
    client: AuthenticatedClient,
    body: PostApiMonitorsDescribeQueryBody,
) -> PostApiMonitorsDescribeQueryResponse200Type0 | PostApiMonitorsDescribeQueryResponse200Type1 | None:
    """Check a query

     Check a query before saving it: whether an online evaluation at this level can run it, where each
    condition is decided and which variables it gives the judge. An invalid query answers 200 with
    `valid: false` and every issue, with the line and column when known. Nothing is saved or run. Count
    what it matches with POST /api/v1/monitors/estimate.

    Args:
        body (PostApiMonitorsDescribeQueryBody):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        PostApiMonitorsDescribeQueryResponse200Type0 | PostApiMonitorsDescribeQueryResponse200Type1
    """

    return (
        await asyncio_detailed(
            client=client,
            body=body,
        )
    ).parsed

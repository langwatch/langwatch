"""A clustering request's model endpoints are the request's, and are judged as such.

Binding the request's model call values as its request env makes an endpoint it
chose need its own key and face the egress fence; the names stay outside the
X_LITELLM_ prefixes, so no value reaches litellm twice.
"""

import functools
from typing import Any, Callable, Mapping, Optional

from langevals_core.engine_proxy import ENGINE_ROUTE_ENV, EngineRoute, engine_route
from langevals_core.request_env import request_env

PARAMS_ENV_PREFIX = "LANGWATCH_CLUSTERING_"
PARAM_BLOCKS = ("litellm_params", "embeddings_litellm_params")


def request_endpoints_env(params: Any, route: Optional[EngineRoute]) -> dict[str, str]:
    """The request's model call values, plus the engine route when a call goes to it."""
    blocks: list[Mapping[str, Any]] = [getattr(params, name) or {} for name in PARAM_BLOCKS]
    env = {
        f"{PARAMS_ENV_PREFIX}{name}_{key}": value
        for name, block in zip(PARAM_BLOCKS, blocks)
        for key, value in block.items()
        if isinstance(value, str)
    }
    if route is not None and any(route.serves(block.get("api_base")) for block in blocks):
        env[ENGINE_ROUTE_ENV] = route.proxy_url
    return env


def with_request_endpoints(endpoint: Callable[..., Any]) -> Callable[..., Any]:
    """Runs the endpoint with the request's model call values bound as its request env."""

    @functools.wraps(endpoint)
    def wrapped(*args: Any, **kwargs: Any) -> Any:
        route = engine_route(kwargs["http_request"].headers)
        with request_env(request_endpoints_env(kwargs["params"], route)):
            return endpoint(*args, **kwargs)

    return wrapped

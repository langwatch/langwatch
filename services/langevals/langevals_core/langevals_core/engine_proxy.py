"""Model calls the app sends through its engine proxy, nlpgo's /go/proxy/v1 (ADR-203).

A call whose base URL host the organization bound to a private endpoint must
not be dialled from here: litellm would resolve the name through DNS. The app
rewrites such a call to go to nlpgo's proxy instead, with the signed bindings
in its extra headers, and nlpgo verifies them and dials the registered
addresses. langevals never reads the bindings and never chooses an address.

The proxy wants the engine's credential. The app sends it to langevals in a
request header, never in the body (a body can be staged in a customer's own
bucket). The proxy itself comes from this server's own configuration,
`LANGWATCH_NLP_SERVICE` plus the proxy path, the same value the app derives;
the app's header must name exactly that proxy, or the request has no route.
This module adds the credential to a call's extra headers only when the call
goes to exactly that proxy, so it can never reach a model provider.

A call that carries the credential never follows a redirect either: the OpenAI
SDK follows one by default, and httpx drops only `Authorization` when it leaves
the origin, so the credential header would go wherever a `Location` points.
"""

import asyncio
import json
import os
import weakref
from typing import Any, Mapping, Optional
from urllib.parse import urlsplit

import httpx
from openai import AsyncOpenAI, OpenAI

ENGINE_PROXY_HEADER = "X-LangWatch-Engine-Proxy"
ENGINE_SECRET_HEADER = "X-LangWatch-NLP-Secret"

# Where the engine is, from this server's configuration; never from a request.
ENGINE_SERVICE_ENV = "LANGWATCH_NLP_SERVICE"
ENGINE_PROXY_PATH = "/go/proxy/v1"

# The api key a proxied call sends; nlpgo reads the credential header, not this.
ENGINE_PROXY_API_KEY = "langwatch-engine-proxy"

# Where the server records the request's engine route in an evaluator's env.
# Never an X_LITELLM_ name, so it is never passed to litellm as an argument.
ENGINE_ROUTE_ENV = "LANGWATCH_ENGINE_PROXY_ROUTE"

# The env prefixes an evaluator's model blocks arrive under.
EVALUATOR_ENV_PREFIXES = ("X_LITELLM_", "X_LITELLM_EMBEDDINGS_")


class EngineRoute:
    """The engine proxy the app named for this request, and its credential."""

    def __init__(self, proxy_url: str, secret: str):
        self.proxy_url = proxy_url
        self.secret = secret

    def serves(self, url: Any) -> bool:
        """Whether `url` is exactly this proxy: same scheme, host, port and path, no query.

        Nothing under the path counts: a client resolves `..` before it sends, so a
        prefix match would admit, and credential, any path on the proxy's host."""
        if not isinstance(url, str) or url == "":
            return False
        try:
            call, proxy = urlsplit(url), urlsplit(self.proxy_url)
            call_port, proxy_port = call.port, proxy.port
        except ValueError:
            return False
        if call.scheme.lower() != proxy.scheme.lower() or call.username or call.password:
            return False
        if call.query or call.fragment or "?" in url or "#" in url:
            return False
        if (call.hostname or "") != (proxy.hostname or "") or call_port != proxy_port:
            return False
        return call.path.rstrip("/") == proxy.path.rstrip("/")


def configured_engine_proxy(environ: Optional[Mapping[str, str]] = None) -> Optional[str]:
    """The engine proxy this server is configured with, or None when it names no engine."""
    service = ((os.environ if environ is None else environ).get(ENGINE_SERVICE_ENV) or "").strip()
    return f"{service.rstrip('/')}{ENGINE_PROXY_PATH}" if service else None


def engine_route(
    headers: Mapping[str, str], environ: Optional[Mapping[str, str]] = None
) -> Optional[EngineRoute]:
    """The configured engine route, when the request's headers name exactly it and carry the credential.

    The proxy URL is always the configured one: a header naming any other proxy,
    or a server with no engine configured, gives no route."""
    configured = configured_engine_proxy(environ)
    lowered = {key.lower(): value for key, value in headers.items()}
    proxy_url = (lowered.get(ENGINE_PROXY_HEADER.lower()) or "").strip()
    secret = (lowered.get(ENGINE_SECRET_HEADER.lower()) or "").strip()
    if configured is None or not proxy_url or not secret:
        return None
    if not EngineRoute(configured, "").serves(proxy_url):
        return None
    return EngineRoute(configured, secret)


def _with_secret(extra_headers: Any, secret: str) -> Optional[str]:
    if extra_headers is None or extra_headers == "":
        headers: Any = {}
    elif isinstance(extra_headers, str):
        try:
            headers = json.loads(extra_headers)
        except ValueError:
            return None
    else:
        headers = dict(extra_headers)
    if not isinstance(headers, dict):
        return None
    return json.dumps({**headers, ENGINE_SECRET_HEADER: secret})


def with_engine_credential(
    params: Optional[dict], route: Optional[EngineRoute], prefix: str = ""
) -> Optional[dict]:
    """The params with the engine's credential added, if they call the engine proxy.

    `prefix` names the key family: "" for litellm parameters, "X_LITELLM_" or
    "X_LITELLM_EMBEDDINGS_" for an evaluator's env. Anything not sent to the
    proxy comes back as it was.
    """
    if params is None or route is None:
        return params
    if not route.serves(params.get(f"{prefix}api_base")):
        return params
    headers = _with_secret(params.get(f"{prefix}extra_headers"), route.secret)
    if headers is None:
        return params
    return {**params, f"{prefix}extra_headers": headers}


def evaluator_env_with_engine_credential(
    env: Optional[dict], route: Optional[EngineRoute]
) -> Optional[dict]:
    """An evaluator's env with the credential added to each model block sent to the proxy.

    The env also names the route under ENGINE_ROUTE_ENV, which the egress fence
    admits; any value a request sent under that name is dropped first, so only
    the app's header can name it.
    """
    if env is None:
        return None
    env = {key: value for key, value in env.items() if key != ENGINE_ROUTE_ENV}
    for prefix in EVALUATOR_ENV_PREFIXES:
        env = with_engine_credential(env, route, prefix)
    if route is not None and any(
        route.serves(env.get(f"{prefix}api_base")) for prefix in EVALUATOR_ENV_PREFIXES
    ):
        env = {**env, ENGINE_ROUTE_ENV: route.proxy_url}
    return env


def is_engine_proxy_model(model: Any) -> bool:
    """Whether litellm sends `model` as an OpenAI call: the only shape the app proxies.

    Other providers build their URL path from the model name, which a request
    chooses, so `..` in it would leave the proxy path with the credential attached."""
    if not isinstance(model, str):
        return False
    return "/" not in model or model.split("/", 1)[0] == "openai"


def engine_route_admits(url: Any, env: Mapping[str, str], model: Any) -> bool:
    """Whether a call of `model` to `url` goes to the engine proxy the server named."""
    proxy_url = env.get(ENGINE_ROUTE_ENV)
    if not proxy_url or not is_engine_proxy_model(model):
        return False
    return EngineRoute(str(proxy_url), "").serves(url)


def _carries_engine_credential(extra_headers: Any) -> bool:
    if isinstance(extra_headers, str):
        try:
            extra_headers = json.loads(extra_headers)
        except ValueError:
            return False
    if not isinstance(extra_headers, Mapping):
        return False
    return any(str(key).lower() == ENGINE_SECRET_HEADER.lower() for key in extra_headers)


def _without_secret(extra_headers: Any) -> dict:
    if isinstance(extra_headers, str):
        extra_headers = json.loads(extra_headers)
    return {
        key: value
        for key, value in extra_headers.items()
        if str(key).lower() != ENGINE_SECRET_HEADER.lower()
    }


_no_redirect_sync_client: list[Optional[httpx.Client]] = [None]
_no_redirect_async_clients: "weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, httpx.AsyncClient]" = (
    weakref.WeakKeyDictionary()
)


def _no_redirect_http_client(is_async: bool) -> httpx.Client | httpx.AsyncClient:
    """An httpx client that never follows a redirect.

    The sync client is shared. An async client's pool holds connections bound
    to the event loop that opened them, so each running loop gets its own,
    dropped with the loop; outside a running loop a fresh one is returned.
    """
    if not is_async:
        if _no_redirect_sync_client[0] is None:
            _no_redirect_sync_client[0] = httpx.Client(follow_redirects=False)
        return _no_redirect_sync_client[0]
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        return httpx.AsyncClient(follow_redirects=False)
    client = _no_redirect_async_clients.get(loop)
    if client is None:
        client = httpx.AsyncClient(follow_redirects=False)
        _no_redirect_async_clients[loop] = client
    return client


def without_redirects_for_engine_credential(kwargs: dict, is_async: bool) -> dict:
    """The litellm call arguments, with a client that never follows a redirect if they carry the credential.

    litellm's own OpenAI client follows redirects. A call whose extra headers
    hold the engine credential gets an OpenAI client of its own for its
    `api_base` instead, so an upstream 3xx fails the call rather than carrying
    the credential to the `Location`. Any other call comes back as it was.
    """
    api_base = kwargs.get("api_base")
    if not api_base or not _carries_engine_credential(kwargs.get("extra_headers")):
        return kwargs
    if not is_engine_proxy_model(kwargs.get("model")):
        return {**kwargs, "extra_headers": _without_secret(kwargs.get("extra_headers"))}
    client_class = AsyncOpenAI if is_async else OpenAI
    options: dict = {}
    if isinstance(kwargs.get("max_retries"), int):
        options["max_retries"] = kwargs["max_retries"]
    client = client_class(
        api_key=kwargs.get("api_key") or ENGINE_PROXY_API_KEY,
        base_url=api_base,
        http_client=_no_redirect_http_client(is_async),
        **options,
    )
    return {**kwargs, "client": client}

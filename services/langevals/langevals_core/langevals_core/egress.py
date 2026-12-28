"""Where a model call may connect, enforced on the HTTP clients litellm uses.

The policy itself is egress_policy.py. Here every httpx request under an
active fence is judged, its host pinned to the checked addresses while it
connects, and each connection's peer judged before anything is written.
"""

import socket
import threading
from contextlib import contextmanager
from contextvars import ContextVar
from functools import wraps
from typing import Iterator, Optional

import anyio
import httpcore
import httpx

from langevals_core import egress_policy as _policy
from langevals_core.egress_policy import (
    Destination,
    EgressDestinationRefusedError,
    EgressPolicy,
    Fence,
    _current_fence,
    _parse_ip,
    bare_host,
    classify,
    egress_refusal,
    server_egress_policy,
)

__all__ = [
    "Destination",
    "EgressDestinationRefusedError",
    "EgressPolicy",
    "Fence",
    "bare_host",
    "classify",
    "egress_refusal",
    "install_egress_fence",
    "server_egress_policy",
]


# Host -> [checked addresses, in-flight connections]. Every connection to a
# host in flight at once shares one answer, judged by each one's own fence.
_pins: dict[str, list] = {}
_pins_lock = threading.Lock()


@contextmanager
def _pinned(fence: Fence, destination: Destination) -> Iterator[None]:
    host = destination.host
    if _parse_ip(host) is not None:
        yield
        return
    with _pins_lock:
        entry = _pins.get(host)
        if entry is None:
            _pins[host] = [destination.addresses, 1]
        else:
            fence.judge_addresses(host, entry[0])
            entry[1] += 1
    try:
        yield
    finally:
        with _pins_lock:
            entry = _pins[host]
            entry[1] -= 1
            if entry[1] == 0:
                del _pins[host]


def _pinned_getaddrinfo(host, port, family=0, type=0, proto=0, flags=0):
    """A pinned name answers with its checked addresses, so a second lookup cannot rebind it."""
    name = host.decode("ascii", "ignore") if isinstance(host, bytes) else host
    with _pins_lock:
        entry = _pins.get(bare_host(name)) if isinstance(name, str) else None
        addresses = entry[0] if entry else None
    if addresses is None:
        return _policy._system_getaddrinfo(host, port, family, type, proto, flags)
    answers = []
    for address in addresses:
        try:
            answers.extend(
                _policy._system_getaddrinfo(
                    address, port, family, type, proto, flags | socket.AI_NUMERICHOST
                )
            )
        except socket.gaierror:
            continue
    if not answers:
        raise socket.gaierror(socket.EAI_NONAME, "no checked address for this family")
    return answers


# The fence and host of the request being sent, for the connection it lands on.
_current_request: ContextVar[Optional[tuple[Fence, str]]] = ContextVar(
    "langevals_egress_request", default=None
)


def _judge_request(fence: Fence, url: httpx.URL, proxied: bool) -> Destination:
    """The request's host judged under its fence; this may block on a lookup."""
    destination = fence.judge_host(url.raw_host.decode("ascii"))
    if not destination.addresses and fence.policy.block_local and not proxied:
        raise EgressDestinationRefusedError(
            "unresolvable_host",
            f"Could not resolve the model endpoint host {destination.host}",
        )
    return destination


@contextmanager
def _guarded(
    url: httpx.URL, proxied: bool = False, destination: Optional[Destination] = None
) -> Iterator[None]:
    """Judge one outgoing request under the active fence and pin its host while it connects.

    Through an outbound proxy the proxy resolves the name itself, so the
    connection's peer is the proxy and is not judged as the destination."""
    fence = _current_fence.get()
    if fence is None:
        yield
        return
    if destination is None:
        destination = _judge_request(fence, url, proxied)
    token = _current_request.set(None if proxied else (fence, destination.host))
    try:
        # Nothing to pin: the proxy resolves the name, or the connection's own
        # lookup fails or answers, and its peer is still judged (_judge_peer).
        if not destination.addresses:
            yield
            return
        with _pinned(fence, destination):
            yield
    finally:
        _current_request.reset(token)


def _judge_peer(connection, request: httpcore.Request) -> None:
    """Nothing is written to a connection, new or kept alive, unless the
    request's fence admits the peer it reached; an unknown peer fails closed."""
    current = _current_request.get()
    if current is None:
        return
    fence, host = current
    if bare_host(request.url.host.decode("ascii")) != host:
        return
    address = connection._network_stream.get_extra_info("server_addr")
    fence.judge_addresses(host, (str(address[0]) if address else "",))


def _fence_protocol_connections() -> None:
    """Judge each request at the HTTP/1.1 or HTTP/2 connection, before it writes."""
    for connection_class in (httpcore.HTTP11Connection, httpcore.HTTP2Connection):
        original = connection_class.__dict__.get("handle_request")
        if original is None or getattr(original, "_egress_fenced", False):
            continue

        def handle(self, request, _original=original):
            _judge_peer(self, request)
            return _original(self, request)

        handle._egress_fenced = True  # type: ignore[attr-defined]
        connection_class.handle_request = wraps(original)(handle)
    for connection_class in (
        httpcore.AsyncHTTP11Connection,
        httpcore.AsyncHTTP2Connection,
    ):
        original = connection_class.__dict__.get("handle_async_request")
        if original is None or getattr(original, "_egress_fenced", False):
            continue

        async def handle_async(self, request, _original=original):
            _judge_peer(self, request)
            return await _original(self, request)

        handle_async._egress_fenced = True  # type: ignore[attr-defined]
        connection_class.handle_async_request = wraps(original)(handle_async)


_PROXY_POOLS = (
    httpcore.HTTPProxy,
    httpcore.SOCKSProxy,
    httpcore.AsyncHTTPProxy,
    httpcore.AsyncSOCKSProxy,
)


def _proxied(transport) -> bool:
    return isinstance(getattr(transport, "_pool", None), _PROXY_POOLS)


def fence_sync_transport(transport_class: type, method: str = "handle_request") -> None:
    original = transport_class.__dict__[method]
    if getattr(original, "_egress_fenced", False):
        return

    @wraps(original)
    def handle(self, request):
        with _guarded(request.url, proxied=_proxied(self)):
            return original(self, request)

    handle._egress_fenced = True  # type: ignore[attr-defined]
    setattr(transport_class, method, handle)


def fence_async_transport(
    transport_class: type, method: str = "handle_async_request"
) -> None:
    original = transport_class.__dict__[method]
    if getattr(original, "_egress_fenced", False):
        return

    @wraps(original)
    async def handle(self, request):
        proxied, fence = _proxied(self), _current_fence.get()
        destination = None
        if fence is not None and _parse_ip(request.url.host) is None:
            # The lookup runs off the event loop, so it never stalls other calls.
            destination = await anyio.to_thread.run_sync(
                _judge_request, fence, request.url, proxied
            )
        with _guarded(request.url, proxied=proxied, destination=destination):
            return await original(self, request)

    handle._egress_fenced = True  # type: ignore[attr-defined]
    setattr(transport_class, method, handle)


def install_egress_fence() -> None:
    """Every httpx request under an active fence is judged and pinned. Idempotent."""
    socket.getaddrinfo = _pinned_getaddrinfo
    fence_sync_transport(httpx.HTTPTransport)
    fence_async_transport(httpx.AsyncHTTPTransport)
    _fence_protocol_connections()

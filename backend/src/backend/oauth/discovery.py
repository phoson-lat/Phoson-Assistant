"""Finding out how to sign in to an MCP server the user added (the MCP authorization spec).

Every address here comes from the server itself, so each one is checked before it is used.
"""
from __future__ import annotations

import ipaddress
import json
import re
import socket
from dataclasses import dataclass
from urllib.parse import urlsplit

import httpx

from backend.oauth.flow import OAuthError

TIMEOUT = 15.0
MAX_DOCUMENT = 64_000
_PARAMETER = re.compile(r'(resource_metadata|scope)="([^"]*)"')


@dataclass(frozen=True)
class SignIn:
    authorize_url: str
    token_url: str
    registration_url: str
    # RFC 8707: what the token is for.
    resource: str
    scopes: tuple[str, ...]


def _addresses(host: str) -> list:
    try:
        found = socket.getaddrinfo(host, None, type=socket.SOCK_STREAM)
    except (OSError, UnicodeError):
        raise OAuthError(f"Could not resolve {host[:100]}") from None
    addresses = [ipaddress.ip_address(item[4][0].split("%")[0]) for item in found]
    return [getattr(address, "ipv4_mapped", None) or address for address in addresses]


def check_endpoint(url: str, server_url: str) -> str:
    """An address the server named, if a sign-in may go there.

    HTTPS only, never link-local (cloud metadata), and a server on the internet cannot
    point this installation at a private network.
    """
    try:
        parts = urlsplit(url)
        host, _ = parts.hostname, parts.port
    except ValueError:
        host, parts = None, None
    if not host or parts.scheme != "https" or parts.username or parts.password or parts.fragment:
        raise OAuthError("Signing in needs https addresses, and the service named one that is not")
    found = _addresses(host)
    if any(address.is_link_local or address.is_unspecified for address in found):
        raise OAuthError("The service named an address that is not allowed")
    # One public address is enough to treat the server as one from the internet. A name that answers
    # differently at connection time still has to present a valid certificate for itself.
    if any(address.is_global for address in _addresses(urlsplit(server_url).hostname or "")):
        if not all(address.is_global for address in found):
            raise OAuthError("The service named a private address for its sign-in")
    return url


def _document(url: str, server_url: str) -> dict | None:
    """A small JSON object, or None when there is none there."""
    check_endpoint(url, server_url)
    try:
        with httpx.stream("GET", url, timeout=TIMEOUT, trust_env=False, headers={"Accept": "application/json"}) as response:
            if response.status_code != 200:
                return None
            data = bytearray()
            for chunk in response.iter_bytes():
                data += chunk
                if len(data) > MAX_DOCUMENT:
                    return None
        found = json.loads(bytes(data))
    except (httpx.HTTPError, ValueError):
        return None
    return found if isinstance(found, dict) else None


def _challenge(server_url: str, transport: str) -> dict[str, str]:
    """What the server says in WWW-Authenticate when asked without a token."""
    hello = {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {
        "protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "Phoson Assistant", "version": "1"}}}
    try:
        with httpx.stream("GET" if transport == "sse" else "POST", server_url, timeout=TIMEOUT, trust_env=False,
                          headers={"Accept": "application/json, text/event-stream"},
                          json=None if transport == "sse" else hello) as response:
            header = response.headers.get("www-authenticate", "") if response.status_code == 401 else None
    except httpx.HTTPError:
        raise OAuthError("Could not reach the server") from None
    if header is None:
        raise OAuthError("This server does not ask you to sign in")
    return dict(_PARAMETER.findall(header))


def _well_known(url: str, name: str) -> list[str]:
    """Where a document about `url` may be published: with its path first, as the RFCs say."""
    parts = urlsplit(url)
    origin, path = f"{parts.scheme}://{parts.netloc}", parts.path.rstrip("/")
    found = [f"{origin}/.well-known/{name}{path}"]
    if path:
        found.append(f"{origin}/.well-known/{name}")
    return found


def _covers(resource: str, server_url: str) -> bool:
    """Whether a resource identifier names this server: same origin, and a parent path at most."""
    one, two = urlsplit(resource), urlsplit(server_url)
    path = one.path.rstrip("/")
    return (one.scheme, one.netloc.lower()) == (two.scheme, two.netloc.lower()) and (
        two.path.rstrip("/") == path or two.path.startswith(path + "/"))


def discover(server_url: str, transport: str) -> SignIn:
    try:
        return _discover(server_url, transport)
    except (ValueError, TypeError):
        # Anything the server published may be of the wrong kind or not a URL at all.
        raise OAuthError("The server's sign-in information is not valid") from None


def _discover(server_url: str, transport: str) -> SignIn:
    check_endpoint(server_url, server_url)
    challenge = _challenge(server_url, transport)
    named = challenge.get("resource_metadata")
    about = None
    for url in [named] if named else _well_known(server_url, "oauth-protected-resource"):
        about = _document(url, server_url)
        if about is not None:
            break
    resource, issuer, scopes = server_url, None, challenge.get("scope", "").split()
    if about is not None:
        if isinstance(about.get("resource"), str):
            # A token for some other service must never be asked for through this server.
            if not _covers(about["resource"], server_url):
                raise OAuthError("The server asks to sign in for a different address than its own")
            resource = about["resource"]
        servers = about.get("authorization_servers")
        if isinstance(servers, list) and servers and isinstance(servers[0], str):
            issuer = servers[0]
        if not scopes and isinstance(about.get("scopes_supported"), list):
            scopes = [item for item in about["scopes_supported"] if isinstance(item, str)]
    if issuer is None:
        # Servers of the 2025-03 spec are their own authorization server.
        parts = urlsplit(server_url)
        issuer = f"{parts.scheme}://{parts.netloc}"
    candidates = _well_known(issuer, "oauth-authorization-server") + _well_known(issuer, "openid-configuration")
    candidates.append(issuer.rstrip("/") + "/.well-known/openid-configuration")
    metadata = None
    for url in dict.fromkeys(candidates):
        metadata = _document(url, server_url)
        if metadata is not None and metadata.get("authorization_endpoint"):
            break
    if not metadata or not metadata.get("authorization_endpoint"):
        raise OAuthError("The server does not publish how to sign in to it")
    if "S256" not in (metadata.get("code_challenge_methods_supported") or []):
        raise OAuthError("The service does not support PKCE, so signing in would not be safe")
    if not metadata.get("registration_endpoint"):
        raise OAuthError("The service does not let applications register themselves; use a token instead")
    urls = [check_endpoint(str(metadata.get(key) or ""), server_url)
            for key in ("authorization_endpoint", "token_endpoint", "registration_endpoint")]
    supported = metadata.get("scopes_supported")
    # Without it some services give no refresh token.
    if isinstance(supported, list) and "offline_access" in supported and "offline_access" not in scopes:
        scopes.append("offline_access")
    return SignIn(*urls, resource=resource, scopes=tuple(scopes))

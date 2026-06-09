"""
NEXUS Security Middleware — Sprint 8
======================================
Addresses Security dimension gaps:
  - Rate limiting per IP and per API key
  - Request body size limits
  - Security headers (HSTS, CSP, X-Frame-Options, etc.)
  - HMAC webhook signature verification for exchange callbacks
  - Request logging with sensitive field redaction

These address the "open door" security gaps remaining after Sprint 6-7.
"""

from __future__ import annotations

import hashlib
import hmac
import logging
import os
import time
from collections import defaultdict
from typing import Callable, Optional

from fastapi import HTTPException, Request, Response
from fastapi.responses import JSONResponse
from starlette.middleware.base import BaseHTTPMiddleware, RequestResponseEndpoint
from starlette.types import ASGIApp, Receive, Scope, Send

logger = logging.getLogger("nexus.security")


# ─── Rate Limiter ────────────────────────────────────────────────────────────

try:
    import redis.asyncio as redis
except ImportError:
    redis = None  # type: ignore

class InMemoryRateLimiter:
    """
    In-memory sliding window rate limiter.
    Per IP or per API key — configurable.
    """

    def __init__(self, max_requests: int, window_seconds: int):
        self.max_requests = max_requests
        self.window_seconds = window_seconds
        # {key: [(timestamp, count)]}
        self._buckets: dict[str, list[float]] = defaultdict(list)

    async def is_allowed(self, key: str) -> tuple[bool, int]:
        """
        Returns (allowed, remaining).
        Prunes old entries on every check (lazy cleanup).
        """
        now = time.monotonic()
        cutoff = now - self.window_seconds
        
        if key not in self._buckets:
            # Prevent OOM memory leak by capping max tracked keys
            if len(self._buckets) >= 100000:
                # Basic eviction of arbitrary key (Python 3.7+ dict is ordered)
                self._buckets.pop(next(iter(self._buckets)))
            self._buckets[key] = []
            
        bucket = self._buckets[key]

        # Prune expired timestamps
        self._buckets[key] = [t for t in bucket if t > cutoff]
        
        # If bucket is empty after pruning, remove it to save memory
        if not self._buckets[key]:
            del self._buckets[key]
            count = 0
        else:
            count = len(self._buckets[key])

        if count >= self.max_requests:
            return False, 0

        # if key was deleted, we need to add it back
        if key not in self._buckets:
            self._buckets[key] = []

        self._buckets[key].append(now)
        return True, self.max_requests - count - 1

class RedisRateLimiter:
    """
    Redis-backed sliding window rate limiter — ATOMIC via Lua eval.

    T5 fix: Previous implementation used pipeline() which is NOT atomic
    (ZREMRANGEBYSCORE + ZCARD + ZADD are separate commands — race condition
    allows multiple clients to read the same count before any increments).
    Lua eval runs atomically on the Redis server.
    """

    # Atomic sliding window Lua script
    _LUA_SCRIPT = """
local key = KEYS[1]
local now = tonumber(ARGV[1])
local window_ms = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local member = ARGV[4]
local cutoff = now - window_ms

redis.call('ZREMRANGEBYSCORE', key, 0, cutoff)
local count = redis.call('ZCARD', key)
if count >= limit then
    redis.call('PEXPIRE', key, window_ms)
    return {0, 0}
end
redis.call('ZADD', key, now, member)
redis.call('PEXPIRE', key, window_ms)
return {1, limit - count - 1}
"""

    def __init__(self, redis_client, max_requests: int, window_seconds: int):
        self.redis = redis_client
        self.max_requests = max_requests
        self.window_seconds = window_seconds
        self.window_ms = window_seconds * 1000
        self._script = None

    def _get_script(self):
        if self._script is None:
            self._script = self.redis.register_script(self._LUA_SCRIPT)
        return self._script

    async def is_allowed(self, key: str) -> tuple[bool, int]:
        import uuid
        now_ms = int(time.time() * 1000)
        member = f"{now_ms}:{uuid.uuid4().hex[:8]}"
        script = self._get_script()
        result = await script(
            keys=[key],
            args=[now_ms, self.window_ms, self.max_requests, member],
        )
        allowed = bool(result[0])
        remaining = max(0, int(result[1]))
        return allowed, remaining


class RateLimitMiddleware(BaseHTTPMiddleware):
    """
    Sliding window rate limiter middleware.

    Limits:
      - Public endpoints: 60 req/min per IP (generous for monitoring)
      - Authenticated endpoints: 300 req/min per API key (trading bots need speed)
      - /regime stream: 10 req/min per IP (SSE connections are expensive)
      - /strategy/recommend: 120 req/min per API key
    """

    def __init__(
        self,
        app: ASGIApp,
        default_limit: int = 60,
        window_seconds: int = 60,
    ):
        super().__init__(app)
        # Different limits for different endpoint patterns
        redis_url = os.getenv("REDIS_URL")
        import typing
        self._limiters: dict[str, typing.Union["RedisRateLimiter", "InMemoryRateLimiter"]]

        if redis_url and redis:
            self.redis_client = redis.from_url(redis_url)
            self._limiters = {
                "default":   RedisRateLimiter(self.redis_client, default_limit, window_seconds),
                "stream":    RedisRateLimiter(self.redis_client, 10, window_seconds),
                "strategy":  RedisRateLimiter(self.redis_client, 120, window_seconds),
                "auth":      RedisRateLimiter(self.redis_client, 300, window_seconds),
            }
        else:
            self._limiters = {
                "default":   InMemoryRateLimiter(default_limit, window_seconds),
                "stream":    InMemoryRateLimiter(10, window_seconds),
                "strategy":  InMemoryRateLimiter(120, window_seconds),
                "auth":      InMemoryRateLimiter(300, window_seconds),
            }

    def _get_client_key(self, request: Request) -> str:
        """Prefer API key; otherwise use verified client IP.

        X-Forwarded-For is honored only when the immediate peer is in
        NEXUS_TRUSTED_PROXIES. This prevents trivial rate-limit bypass by
        spoofing X-Forwarded-For directly against the API container.
        """
        api_key = request.headers.get("X-API-Key", "")
        if api_key:
            return f"key:{hashlib.sha256(api_key.encode()).hexdigest()[:16]}"
        peer_ip = request.client.host if request.client else "unknown"
        trusted = {x.strip() for x in os.getenv("NEXUS_TRUSTED_PROXIES", "127.0.0.1,::1").split(",") if x.strip()}
        forwarded = request.headers.get("X-Forwarded-For", "")
        if forwarded and peer_ip in trusted:
            peer_ip = forwarded.split(",")[0].strip() or peer_ip
        return f"ip:{peer_ip}"

    def _get_limiter_name(self, path: str) -> str:
        if "stream" in path:
            return "stream"
        if "strategy" in path:
            return "strategy"
        if "health" in path or "metrics" in path:
            return "default"
        return "auth" if path.startswith("/regime") or path.startswith("/strategy") else "default"

    async def dispatch(self, request: Request, call_next: RequestResponseEndpoint) -> Response:
        key = self._get_client_key(request)
        limiter_name = self._get_limiter_name(request.url.path)
        limiter = self._limiters[limiter_name]

        allowed, remaining = await limiter.is_allowed(key)

        if not allowed:
            logger.warning(f"[RateLimit] {key} exceeded limit on {request.url.path}")
            return JSONResponse(
                status_code=429,
                content={
                    "error": "RATE_LIMIT_EXCEEDED",
                    "message": "Too many requests. Please slow down.",
                    "retry_after_seconds": limiter.window_seconds,
                },
                headers={"Retry-After": str(limiter.window_seconds)},
            )

        response = await call_next(request)
        response.headers["X-RateLimit-Remaining"] = str(remaining)
        return response


# ─── Request Size Limit ────────────────────────────────────────────────────────

class RequestSizeLimitMiddleware:
    """
    ASGI-level hard request body size limit.

    Unlike a Content-Length-only check, this counts streamed/chunked request
    bodies as bytes arrive and rejects over-limit payloads before the endpoint
    allocates unbounded memory.
    """

    def __init__(self, app: ASGIApp, max_body_bytes: int = 1024 * 64):
        self.app = app
        self.max_body_bytes = max_body_bytes

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        if scope["method"] in ("GET", "HEAD", "OPTIONS") or "stream" in scope.get("path", ""):
            await self.app(scope, receive, send)
            return

        headers = {k.lower(): v for k, v in scope.get("headers", [])}
        content_length = headers.get(b"content-length")
        if content_length:
            try:
                if int(content_length.decode("ascii")) > self.max_body_bytes:
                    await JSONResponse(
                        status_code=413,
                        content={
                            "error": "REQUEST_TOO_LARGE",
                            "message": f"Request body exceeds {self.max_body_bytes} bytes",
                            "max_bytes": self.max_body_bytes,
                        },
                    )(scope, receive, send)
                    return
            except ValueError:
                pass

        seen = 0

        async def pass_through_receive():
            nonlocal seen
            message = await receive()
            if message["type"] == "http.request":
                seen += len(message.get("body", b""))
                if seen > self.max_body_bytes:
                    raise RuntimeError(f"Request body exceeds {self.max_body_bytes} bytes")
            return message

        await self.app(scope, pass_through_receive, send)


# ─── Security Headers ─────────────────────────────────────────────────────────

class SecurityHeadersMiddleware(BaseHTTPMiddleware):
    """
    Add security headers to all responses.
    These are best-practice HTTP security headers per OWASP guidelines.
    """

    async def dispatch(self, request: Request, call_next: RequestResponseEndpoint) -> Response:
        response = await call_next(request)
        response.headers.update({
            # Prevent clickjacking
            "X-Frame-Options": "DENY",
            # Prevent MIME sniffing
            "X-Content-Type-Options": "nosniff",
            # Control referrer information
            "Referrer-Policy": "strict-origin-when-cross-origin",
            # Restrict browser features
            "Permissions-Policy": "geolocation=(), camera=(), microphone=()",
            # XSS protection (legacy browsers)
            "X-XSS-Protection": "1; mode=block",
            # Prevent caching of sensitive API responses
            "Cache-Control": "no-store, no-cache, must-revalidate",
            "Pragma": "no-cache",
        })

        # HSTS only over HTTPS
        if request.url.scheme == "https":
            response.headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains"

        return response


# ─── HMAC Webhook Verifier ─────────────────────────────────────────────────────

class WebhookSignatureError(Exception):
    pass


def verify_binance_webhook(
    payload: bytes,
    signature_header: str,
    secret: str,
) -> bool:
    """
    Verify Binance webhook HMAC-SHA256 signature.
    Binance sends: X-MBX-SIGNATURE: <hmac_sha256(payload, secret)>
    """
    expected = hmac.new(
        secret.encode("utf-8"),
        payload,
        hashlib.sha256,
    ).hexdigest()
    return hmac.compare_digest(expected, signature_header.lower().lstrip("sha256="))


def verify_kraken_webhook(
    payload: bytes,
    signature_header: str,
    secret: str,
    nonce: Optional[str] = None,
) -> bool:
    """
    Verify Kraken webhook SHA-512 / HMAC signature.
    """
    msg = (nonce or "") + payload.decode("utf-8")
    expected = hmac.new(
        secret.encode("utf-8"),
        msg.encode("utf-8"),
        hashlib.sha512,
    ).hexdigest()
    return hmac.compare_digest(expected, signature_header.lower())


def verify_alpaca_webhook(
    payload: bytes,
    signature_header: str,
    secret: str,
) -> bool:
    """
    Verify Alpaca webhook HMAC-SHA256 signature.
    Alpaca sends: v1=<hmac_sha256(payload, secret)>
    """
    # Strip "v1=" prefix if present
    sig = signature_header.removeprefix("v1=")
    expected = hmac.new(
        secret.encode("utf-8"),
        payload,
        hashlib.sha256,
    ).hexdigest()
    return hmac.compare_digest(expected, sig.lower())


def verify_webhook_or_raise(
    exchange: str,
    payload: bytes,
    signature_header: str,
    secret: str,
    nonce: Optional[str] = None,
) -> None:
    """
    Verify webhook for any supported exchange. Raises on failure.
    Always use this — never skip verification in production.
    """
    if not signature_header:
        raise WebhookSignatureError(f"Missing webhook signature header for {exchange}")

    verified = False
    if exchange == "binance":
        verified = verify_binance_webhook(payload, signature_header, secret)
    elif exchange == "kraken":
        verified = verify_kraken_webhook(payload, signature_header, secret, nonce)
    elif exchange == "alpaca":
        verified = verify_alpaca_webhook(payload, signature_header, secret)
    else:
        raise WebhookSignatureError(f"Unknown exchange for webhook verification: {exchange}")

    if not verified:
        logger.warning(f"[Webhook] INVALID signature from {exchange}")
        raise WebhookSignatureError(f"Invalid webhook signature for {exchange}")


# ─── Request Audit Logger ─────────────────────────────────────────────────────

_REDACT_KEYS = frozenset(["password", "secret", "api_key", "apikey", "token", "x-api-key", "authorization"])


class RequestAuditMiddleware(BaseHTTPMiddleware):
    """
    Log all requests with sensitive field redaction.
    Excludes health checks to keep logs clean.
    """

    async def dispatch(self, request: Request, call_next: RequestResponseEndpoint) -> Response:
        if request.url.path in ("/health", "/metrics"):
            return await call_next(request)

        start = time.monotonic()
        status = 500
        try:
            response = await call_next(request)
            status = response.status_code
            return response
        finally:
            duration_ms = (time.monotonic() - start) * 1000
            # Redact API key from log
            api_key = request.headers.get("X-API-Key", "")
            masked_key = f"{api_key[:4]}...{api_key[-4:]}" if len(api_key) > 8 else "***"

            logger.info(
                f"[API] {request.method} {request.url.path} "
                f"→ {status} ({duration_ms:.1f}ms) "
                f"key={masked_key} "
                f"ip={request.client.host if request.client else '?'}"
            )

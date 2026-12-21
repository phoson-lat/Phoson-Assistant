"""Unit tests for the in-memory sliding-window rate limiter."""
from __future__ import annotations

import unittest
from types import SimpleNamespace

from fastapi import HTTPException

from backend.rate_limit import RateLimiter, client_ip, enforce_rate_limit


class RateLimiterTests(unittest.TestCase):
    def test_allows_up_to_limit_then_blocks_until_window_slides(self):
        limiter = RateLimiter(limit=2, window_seconds=10)
        self.assertEqual(limiter.allow("ip1", now=0.0), (True, 0))
        self.assertEqual(limiter.allow("ip1", now=2.0), (True, 0))
        allowed, retry_after = limiter.allow("ip1", now=3.0)
        self.assertFalse(allowed)
        self.assertGreaterEqual(retry_after, 1)
        # Another key is independent.
        self.assertEqual(limiter.allow("ip2", now=3.0), (True, 0))
        # Once the oldest hit expires, requests are allowed again.
        self.assertEqual(limiter.allow("ip1", now=10.5), (True, 0))

    def test_enforce_raises_429_with_retry_after(self):
        limiter = RateLimiter(limit=1, window_seconds=30)
        enforce_rate_limit(limiter, "k")
        with self.assertRaises(HTTPException) as ctx:
            enforce_rate_limit(limiter, "k", detail="Slow down")
        self.assertEqual(ctx.exception.status_code, 429)
        self.assertEqual(ctx.exception.detail, "Slow down")
        self.assertIn("Retry-After", ctx.exception.headers)

    def test_client_ip_prefers_forwarded_headers(self):
        req = SimpleNamespace(
            headers={"x-forwarded-for": "203.0.113.7, 10.0.0.1", "x-real-ip": "198.51.100.2"},
            client=SimpleNamespace(host="127.0.0.1"),
        )
        self.assertEqual(client_ip(req), "203.0.113.7")
        req2 = SimpleNamespace(headers={"x-real-ip": "198.51.100.2"}, client=SimpleNamespace(host="127.0.0.1"))
        self.assertEqual(client_ip(req2), "198.51.100.2")
        req3 = SimpleNamespace(headers={}, client=SimpleNamespace(host="127.0.0.1"))
        self.assertEqual(client_ip(req3), "127.0.0.1")


if __name__ == "__main__":
    unittest.main()

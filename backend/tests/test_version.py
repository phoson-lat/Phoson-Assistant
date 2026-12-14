"""Unit coverage for GET /version and POST /version/check (no network, no DB)."""
import os
import unittest
from unittest.mock import patch

from backend.api import version


class _FakeResponse:
    def __init__(self, status_code=200, tag_name=None):
        self.status_code = status_code
        self._tag_name = tag_name

    def json(self):
        return {"tag_name": self._tag_name} if self._tag_name else {}


def _fake_async_client(response=None, error=None):
    """Build a stand-in for httpx.AsyncClient that records request URLs."""
    requested_urls = []

    class FakeAsyncClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return False

        async def get(self, url, headers=None):
            requested_urls.append(url)
            if error is not None:
                raise error
            return response

    return FakeAsyncClient, requested_urls


class VersionEndpointTests(unittest.TestCase):
    def setUp(self):
        version._latest_version_cache = None
        version._cache_timestamp = 0.0
        self.env = patch.dict(os.environ, {"PHOSON_VERSION_REPO": "phoson-lat/Phoson-Assistant"})
        self.env.start()
        self.current = patch.object(version, "_get_current_version", return_value="0.1.0")
        self.current.start()

        from fastapi.testclient import TestClient
        from backend.main import app

        self.client = TestClient(app)

    def tearDown(self):
        self.current.stop()
        self.env.stop()
        version._latest_version_cache = None
        version._cache_timestamp = 0.0

    def test_reports_update_when_latest_is_newer(self):
        fake, urls = _fake_async_client(_FakeResponse(200, "v0.2.0"))
        with patch.object(version.httpx, "AsyncClient", fake):
            response = self.client.get("/version")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            response.json(),
            {
                "current": "0.1.0",
                "latest": "0.2.0",
                "update_available": True,
                "release_url": "https://github.com/phoson-lat/Phoson-Assistant/releases/tag/v0.2.0",
                "notes": "Version 0.2.0 is available",
            },
        )
        self.assertEqual(
            urls,
            ["https://api.github.com/repos/phoson-lat/Phoson-Assistant/releases/latest"],
        )

    def test_empty_repo_env_falls_back_to_default(self):
        # Compose injects PHOSON_VERSION_REPO="" when unset, which must not
        # produce a malformed api.github.com/repos//releases/latest URL.
        fake, urls = _fake_async_client(_FakeResponse(200, "v0.2.0"))
        with patch.dict(os.environ, {"PHOSON_VERSION_REPO": ""}):
            with patch.object(version.httpx, "AsyncClient", fake):
                self.client.get("/version")
        self.assertEqual(
            urls,
            ["https://api.github.com/repos/phoson-lat/Phoson-Assistant/releases/latest"],
        )

    def test_no_update_when_latest_equals_current(self):
        fake, _ = _fake_async_client(_FakeResponse(200, "v0.1.0"))
        with patch.object(version.httpx, "AsyncClient", fake):
            body = self.client.get("/version").json()
        self.assertEqual(body["latest"], "0.1.0")
        self.assertFalse(body["update_available"])
        self.assertIsNone(body["release_url"])

    def test_latest_is_none_when_github_errors(self):
        fake, _ = _fake_async_client(_FakeResponse(500))
        with patch.object(version.httpx, "AsyncClient", fake):
            body = self.client.get("/version").json()
        self.assertIsNone(body["latest"])
        self.assertFalse(body["update_available"])

    def test_force_check_bypasses_cache(self):
        version._latest_version_cache = "9.9.9"
        import time

        version._cache_timestamp = time.time()
        fake, urls = _fake_async_client(_FakeResponse(200, "v0.1.0"))
        with patch.object(version.httpx, "AsyncClient", fake):
            body = self.client.post("/version/check").json()
        self.assertEqual(body["latest"], "0.1.0")
        self.assertEqual(len(urls), 1)


class CompareVersionsTests(unittest.TestCase):
    def test_semantic_comparison_with_padding(self):
        self.assertTrue(version._compare_versions("0.1.0", "0.2.0"))
        self.assertTrue(version._compare_versions("1.2", "1.2.1"))
        self.assertFalse(version._compare_versions("1.2", "1.2.0"))
        self.assertFalse(version._compare_versions("2.0.0", "1.9.9"))


if __name__ == "__main__":
    unittest.main()

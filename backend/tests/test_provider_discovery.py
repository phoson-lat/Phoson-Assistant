import unittest
from unittest.mock import patch

from fastapi import HTTPException
import httpx

from backend.api import provider_discovery as discovery


class Row:
    provider = "ollama"
    base_url = "http://localhost:11434"
    encrypted_api_key = None


class User:
    id = 1


class ProviderDiscoveryTests(unittest.IsolatedAsyncioTestCase):
    def setup_discovery(self, row, handler):
        real_client = httpx.AsyncClient
        class Client:
            def __init__(self, **kwargs):
                self.client = real_client(transport=httpx.MockTransport(handler))

            async def __aenter__(self):
                return await self.client.__aenter__()

            async def __aexit__(self, *args):
                return await self.client.__aexit__(*args)

        self.patches = [
            patch.object(discovery, "_connection", lambda *_: row),
            patch.object(discovery, "_safe_url", lambda url, provider, **kwargs: url),
            patch.object(discovery, "_credentials", lambda r: (r.base_url, {"Authorization": "Bearer secret"} if r.provider != "ollama" else {})),
            patch.object(discovery.httpx, "AsyncClient", Client),
        ]
        for item in self.patches:
            item.start()
        for item in self.patches:
            self.addCleanup(item.stop)

    def _stop_patches(self):
        for item in reversed(self.patches):
            item.stop()

    async def test_ollama_tags_without_key(self):
        def handler(request):
            self.assertEqual(request.url.path, "/api/tags")
            self.assertNotIn("authorization", request.headers)
            return httpx.Response(200, json={"models": [{"name": "llama3"}]})

        self.setup_discovery(Row(), handler)
        self.assertEqual(await discovery.discover_models(1, User()), [{"id": "llama3", "name": "llama3"}])

    async def test_anthropic_has_more_last_id(self):
        row = Row()
        row.provider = "anthropic"
        calls = []

        def handler(request):
            calls.append(dict(request.url.params))
            body = {"data": [{"id": str(len(calls))}], "has_more": len(calls) == 1,
                    "last_id": "cursor" if len(calls) == 1 else None}
            return httpx.Response(200, json=body)

        self.setup_discovery(row, handler)
        self.assertEqual(len(await discovery.discover_models(1, User())), 2)
        self.assertEqual(calls[1]["after_id"], "cursor")

    async def test_non_2xx_and_redirect_rejected(self):
        for status in (302, 401, 500):
            with self.subTest(status=status):
                self.setup_discovery(Row(), lambda request: httpx.Response(status, json={}))
                with self.assertRaises(HTTPException) as exc:
                    await discovery.discover_models(1, User())
                self.assertEqual(exc.exception.status_code, 502)
                self._stop_patches()

    async def test_chatgpt_uses_connection_tokens_and_engine_catalog(self):
        from types import SimpleNamespace
        from unittest.mock import AsyncMock
        row = Row()
        row.provider = "chatgpt"
        row.base_url = "https://chatgpt.com/backend-api/codex"
        self.setup_discovery(row, lambda request: httpx.Response(200, json={}))
        tokens = object()
        with patch("backend.integrations.chatgpt_credentials.get_chatgpt_tokens", return_value=tokens) as get_tokens, \
             patch("phoson_llm.chats.chatgpt.list_models", new=AsyncMock(return_value=[SimpleNamespace(slug="gpt-test", label="GPT Test")])) as listing:
            result = await discovery.discover_models(1, User())
        self.assertEqual(result, [{"id": "gpt-test", "name": "GPT Test"}])
        get_tokens.assert_called_once_with(1, 1)
        self.assertIs(listing.await_args.kwargs["tokens"], tokens)

    async def test_openrouter_tests_auth_key_endpoint(self):
        row = Row()
        row.provider = "openrouter"
        row.base_url = "https://openrouter.ai/api/v1"

        def handler(request):
            self.assertTrue(request.url.path.endswith("/auth/key"))
            self.assertEqual(request.headers["authorization"], "Bearer secret")
            return httpx.Response(200, json={"data": {"label": "key"}})

        self.setup_discovery(row, handler)
        self.assertEqual(await discovery.test_connection(1, User()), {"ok": True})


if __name__ == "__main__":
    unittest.main()

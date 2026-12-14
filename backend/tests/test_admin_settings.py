"""Unit coverage for admin settings validation/seeding and connector secrets."""
import json
import os
import types
import unittest
from datetime import datetime, timezone
from unittest.mock import patch

from pydantic import ValidationError

from backend.api.connectors import (
    CHANNEL_CATALOG,
    INTEGRATION_CATALOG,
    TOOL_CATALOG,
    _encrypt_secret,
    _view,
)
from backend.api.provider_connections import _fernet
from backend.models.app_settings import get_or_create_app_settings, parse_allowlist
from backend.schemas.admin_settings import AppSettingsPatch, normalize_allowlist_entry


class AllowlistValidationTests(unittest.TestCase):
    def test_accepts_private_and_loopback_entries(self):
        self.assertEqual(normalize_allowlist_entry("http://127.0.0.1:11434/"), "http://127.0.0.1:11434")
        self.assertEqual(normalize_allowlist_entry("http://ollama:11434"), "http://ollama:11434")
        self.assertEqual(normalize_allowlist_entry("https://vllm.local:8000/v1"), "https://vllm.local:8000/v1")

    def test_rejects_public_link_local_and_credentialed_urls(self):
        for value in (
            "https://8.8.8.8:11434",
            "http://169.254.1.1:11434",
            "http://user:pass@127.0.0.1:11434",
            "http://127.0.0.1:11434?x=1",
            "ftp://127.0.0.1:11434",
        ):
            with self.subTest(value=value), self.assertRaises(ValueError):
                normalize_allowlist_entry(value)

    def test_patch_normalizes_and_dedupes_and_validates_repo(self):
        patch = AppSettingsPatch(
            ollama_allowlist=["http://127.0.0.1:11434/", "http://127.0.0.1:11434"],
            version_repo="phoson-lat/Phoson-Assistant",
        )
        self.assertEqual(patch.ollama_allowlist, ["http://127.0.0.1:11434"])
        with self.assertRaises(ValidationError):
            AppSettingsPatch(version_repo="no-slash-here")

    def test_parse_allowlist(self):
        self.assertEqual(parse_allowlist("http://a:1, http://b:2/,"), {"http://a:1", "http://b:2"})
        self.assertEqual(parse_allowlist(""), set())


class _FakeSession:
    def __init__(self):
        self.added = None

    def get(self, model, key):
        return None

    def add(self, row):
        self.added = row

    def flush(self):
        pass


class SettingsSeedingTests(unittest.TestCase):
    def test_first_read_seeds_from_environment(self):
        session = _FakeSession()
        env = {
            "PHOSON_OLLAMA_ALLOWLIST": "http://127.0.0.1:11434",
            "PHOSON_VLLM_ALLOWLIST": "http://vllm:8000/v1",
            "PHOSON_VERSION_REPO": "acme/phoson",
            "SANDBOX_ENABLED": "true",
        }
        with patch.dict(os.environ, env):
            row = get_or_create_app_settings(session)
        self.assertEqual(row.id, 1)
        self.assertEqual(row.ollama_allowlist, "http://127.0.0.1:11434")
        self.assertEqual(row.version_repo, "acme/phoson")
        self.assertTrue(row.sandbox_enabled)
        # Root execution is never seeded from the environment into the UI setting.
        self.assertFalse(row.sandbox_allow_root)


class ConnectorSecretTests(unittest.TestCase):
    def test_secret_roundtrip_and_view_hides_it(self):
        from cryptography.fernet import Fernet

        key = Fernet.generate_key().decode()
        with patch.dict(os.environ, {"PHOSON_CREDENTIAL_KEY": key}):
            encrypted = _encrypt_secret({"token": "s3cr3t"})
            self.assertNotIn("s3cr3t", encrypted)
            self.assertEqual(json.loads(_fernet().decrypt(encrypted.encode())), {"token": "s3cr3t"})
        now = datetime.now(timezone.utc)
        row = types.SimpleNamespace(
            id=1, kind="github", name="GitHub", enabled=True,
            encrypted_secret=encrypted, config={}, created_at=now, updated_at=now,
        )
        view = _view(row)
        self.assertTrue(view.has_secret)
        self.assertEqual(view.status, "configured")
        self.assertFalse(hasattr(view, "secret"))

    def test_catalogs_have_unique_ids(self):
        for catalog in (INTEGRATION_CATALOG, CHANNEL_CATALOG, TOOL_CATALOG):
            ids = [entry["id"] for entry in catalog]
            self.assertEqual(len(ids), len(set(ids)))
        purchase = next(tool for tool in TOOL_CATALOG if tool["id"] == "purchase")
        self.assertTrue(purchase.get("locked"))


if __name__ == "__main__":
    unittest.main()

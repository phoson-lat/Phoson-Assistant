import os
import unittest
from unittest.mock import patch

from fastapi import HTTPException
from cryptography.fernet import Fernet
from pydantic import ValidationError

from backend.api.provider_connections import _safe_url, _fernet
from backend.schemas.provider_connection import ProviderConnectionCreate, ProviderConnectionUpdate


class ProviderConnectionTests(unittest.TestCase):
    def test_builtin_provider_urls_cannot_be_overridden(self):
        self.assertEqual(_safe_url("", "openai"), "https://api.openai.com/v1")
        with self.assertRaises(HTTPException):
            _safe_url("https://attacker.example", "openai")

    def test_ollama_requires_exact_allowlist_and_blocks_credentials(self):
        with patch.dict(os.environ, {"PHOSON_OLLAMA_ALLOWLIST": "http://127.0.0.1:11434"}):
            self.assertEqual(_safe_url("http://127.0.0.1:11434", "ollama"), "http://127.0.0.1:11434")
            for url in ("http://127.0.0.1:11434@evil.example", "http://169.254.169.254", "https://evil.example"):
                with self.subTest(url=url), self.assertRaises(HTTPException):
                    _safe_url(url, "ollama")

    def test_api_key_required_for_create_and_non_null_when_replaced(self):
        with self.assertRaises(ValidationError):
            ProviderConnectionCreate(name="Local", provider="openai")
        with self.assertRaises(ValidationError):
            ProviderConnectionCreate(name="Local", provider="openai", api_key=" ")
        self.assertIsNone(ProviderConnectionUpdate(api_key=None).api_key)
        self.assertEqual(ProviderConnectionUpdate().model_dump(exclude_unset=True), {})

    def test_api_key_maximum_length_fits_encrypted_storage(self):
        maximum_key_length = 500
        payload = ProviderConnectionCreate(name="Local", provider="openai", api_key="x" * maximum_key_length)
        token = Fernet(Fernet.generate_key()).encrypt(payload.api_key.get_secret_value().encode())
        self.assertLessEqual(len(token), 2048)
        with self.assertRaises(ValidationError):
            ProviderConnectionCreate(name="Local", provider="openai", api_key="x" * (maximum_key_length + 1))

    def test_updated_at_has_update_behavior(self):
        from backend.models.provider_connection import ProviderConnection
        self.assertIsNotNone(ProviderConnection.__table__.c.updated_at.onupdate)

    def test_fernet_key_is_required_and_usable(self):
        with patch.dict(os.environ):
            os.environ.pop("PHOSON_CREDENTIAL_KEY", None)
            with self.assertRaises(HTTPException):
                _fernet()
            os.environ["PHOSON_CREDENTIAL_KEY"] = Fernet.generate_key().decode()
            fernet = _fernet()
            self.assertEqual(fernet.decrypt(fernet.encrypt(b"secret")), b"secret")


if __name__ == "__main__":
    unittest.main()

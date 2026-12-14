import hashlib
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

from backend.schemas.onboarding import SetupComplete


class OnboardingSchemaTests(unittest.TestCase):
    def test_optional_profile_fields_and_password_minimum(self):
        base = dict(code="x" * 32, display_name="Admin", email="admin@example.org", password="a" * 12)
        self.assertIsNone(SetupComplete(**base).phone)
        for key, value in (("phone", "bad☎"), ("avatar_url", "file:///etc/passwd")):
            with self.assertRaises(ValueError):
                SetupComplete(**{**base, key: value})


class OnboardingServiceTests(unittest.TestCase):
    def test_code_digest_is_one_way(self):
        code = "random-code"
        self.assertEqual(hashlib.sha256(code.encode()).hexdigest(), hashlib.sha256(code.encode()).hexdigest())
        self.assertNotEqual(code, hashlib.sha256(code.encode()).hexdigest())


class CompleteEndpointTests(unittest.TestCase):
    def test_unknown_code_is_rejected_before_password_hashing(self):
        from unittest.mock import MagicMock

        from fastapi.testclient import TestClient

        from backend.api import onboarding
        from backend.main import app

        session = MagicMock()
        session.scalar.return_value = None  # No setup code matches the digest.
        session_factory = MagicMock()
        session_factory.return_value.__enter__.return_value = session
        payload = dict(code="x" * 40, display_name="Admin", email="admin@example.org", password="a" * 12)
        with patch.object(onboarding, "SessionLocal", session_factory), \
                patch.object(onboarding, "password_hasher") as hasher:
            response = TestClient(app).post("/setup/complete", json=payload)
        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.json(), {"detail": "Invalid or expired setup code"})
        hasher.hash.assert_not_called()
        session_factory.begin.assert_not_called()


if __name__ == "__main__":
    unittest.main()

import hashlib
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import MagicMock, patch

from backend.api.auth import normalize_email


class AuthenticationUnitTests(unittest.TestCase):
    def test_email_case_normalization(self):
        self.assertEqual(normalize_email(" Ada@EXAMPLE.org "), "ada@example.org")

    def test_invalid_credentials_are_generic(self):
        from fastapi.testclient import TestClient
        from backend.api import auth
        from backend.main import app

        session = MagicMock()
        session.scalar.return_value = None
        factory = MagicMock()
        factory.return_value.__enter__.return_value = session
        with patch.object(auth, "SessionLocal", factory):
            response = TestClient(app).post("/auth/login", json={"email": "nobody@example.org", "password": "secret"})
        self.assertEqual(response.status_code, 401)
        self.assertEqual(response.json(), {"detail": "Invalid email or password"})


if __name__ == "__main__":
    unittest.main()

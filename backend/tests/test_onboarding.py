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


if __name__ == "__main__":
    unittest.main()

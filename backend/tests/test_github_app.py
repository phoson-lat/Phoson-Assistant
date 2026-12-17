"""GitHub App setup helpers: manifest, state token, webhook signatures, and the app JWT."""
import base64
import hashlib
import hmac
import json
import unittest
from unittest.mock import patch

import httpx
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa

from backend.github import app as github_app
from backend.github import client as github

KEY = {"PHOSON_CREDENTIAL_KEY": "wbB612oAQkMjWv79UsUVdg_ez9k5FHxlylnVTt1zcHs="}


def _unb64(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


@patch.dict("os.environ", KEY)
class GitHubAppTests(unittest.TestCase):
    def test_manifest_points_github_back_at_this_app(self):
        manifest = github_app.build_manifest("https://phoson.example.com/whatever", "https://smee.io/abc", "Phoson test")
        self.assertEqual(manifest["redirect_url"], "https://phoson.example.com/integrations/github/created")
        self.assertEqual(manifest["setup_url"], "https://phoson.example.com/integrations/github/installed")
        self.assertEqual(manifest["hook_attributes"], {"url": "https://smee.io/abc", "active": True})
        self.assertFalse(manifest["public"])
        self.assertEqual(manifest["default_permissions"]["pull_requests"], "write")
        self.assertEqual(manifest["default_permissions"]["contents"], "read")
        for bad in ("javascript:alert(1)", "https://user:pw@host", "not a url"):
            with self.assertRaises(github_app.SetupError):
                github_app.build_manifest(bad, "https://smee.io/abc", "x")
        with self.assertRaises(github_app.SetupError):
            github_app.build_manifest("https://a.example", "https://smee.io/abc", "x" * 35)

    def test_organization_apps_are_created_under_the_organization(self):
        self.assertEqual(github_app.manifest_action("phoson-lat", "s"), "https://github.com/organizations/phoson-lat/settings/apps/new?state=s")
        self.assertEqual(github_app.manifest_action(None, "s"), "https://github.com/settings/apps/new?state=s")
        with self.assertRaises(github_app.SetupError):
            github_app.manifest_action("../evil", "s")

    def test_local_webhook_urls_get_a_warning(self):
        self.assertIsNotNone(github_app.webhook_url_problem("http://127.0.0.1:8080/api/webhooks/github"))
        self.assertIsNotNone(github_app.webhook_url_problem("http://localhost/api/webhooks/github"))
        self.assertIsNone(github_app.webhook_url_problem("https://smee.io/abc"))

    def test_state_is_bound_to_the_user_and_expires(self):
        state = github_app.sign_state(7, now=1000)
        self.assertTrue(github_app.check_state(state, 7, now=1000))
        self.assertFalse(github_app.check_state(state, 8, now=1000))
        self.assertFalse(github_app.check_state(state, 7, now=1000 + github_app.STATE_TTL_SECONDS + 1))
        encoded, mac = state.split(".")
        forged = base64.urlsafe_b64encode(b"8.99999999999.x").decode().rstrip("=") + "." + mac
        self.assertFalse(github_app.check_state(forged, 8, now=1000))
        self.assertFalse(github_app.check_state("garbage", 7))

    def test_webhook_signature_is_checked_against_the_raw_body(self):
        body = b'{"zen":"Keep it logically awesome."}'
        good = "sha256=" + hmac.new(b"secret", body, hashlib.sha256).hexdigest()
        self.assertTrue(github_app.verify_signature("secret", body, good))
        self.assertFalse(github_app.verify_signature("other", body, good))
        self.assertFalse(github_app.verify_signature("secret", body + b" ", good))
        self.assertFalse(github_app.verify_signature("secret", body, None))
        self.assertFalse(github_app.verify_signature("secret", body, "sha1=abc"))

    def test_secrets_round_trip_encrypted(self):
        sealed = github_app.encrypt("-----BEGIN RSA PRIVATE KEY-----")
        self.assertNotIn("PRIVATE", sealed)
        self.assertEqual(github_app.decrypt(sealed), "-----BEGIN RSA PRIVATE KEY-----")


class AppJwtTests(unittest.TestCase):
    def test_app_jwt_is_signed_rs256_with_the_app_key(self):
        key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        pem = key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.TraditionalOpenSSL,
                                serialization.NoEncryption()).decode()
        token = github.app_jwt(12345, pem, now=1_000_000)
        header, claims, signature = token.split(".")
        self.assertEqual(json.loads(_unb64(header)), {"alg": "RS256", "typ": "JWT"})
        self.assertEqual(json.loads(_unb64(claims)), {"iat": 999_940, "exp": 1_000_480, "iss": "12345"})
        # Raises if the signature does not verify.
        key.public_key().verify(_unb64(signature), f"{header}.{claims}".encode(), padding.PKCS1v15(), hashes.SHA256())

    def test_installation_tokens_are_reused_until_they_near_expiry(self):
        key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        pem = key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                serialization.NoEncryption()).decode()
        calls = []

        def handler(request: httpx.Request):
            calls.append(request.url.path)
            self.assertTrue(request.headers["Authorization"].startswith("Bearer "))
            return httpx.Response(201, json={"token": f"ghs_{len(calls)}"})

        http = httpx.Client(transport=httpx.MockTransport(handler))
        credentials = github.AppCredentials(app_id=99, private_key_pem=pem)
        github.forget_tokens(99)
        self.assertEqual(github.installation_token(credentials, 5, client=http), "ghs_1")
        self.assertEqual(github.installation_token(credentials, 5, client=http), "ghs_1")
        self.assertEqual(calls, ["/app/installations/5/access_tokens"])
        github.forget_tokens(99)
        self.assertEqual(github.installation_token(credentials, 5, client=http), "ghs_2")

    def test_github_errors_carry_the_status_and_message(self):
        http = httpx.Client(transport=httpx.MockTransport(lambda request: httpx.Response(404, json={"message": "Not Found"})))
        with self.assertRaises(github.GitHubError) as raised:
            github.convert_manifest("code", client=http)
        self.assertEqual(raised.exception.status, 404)
        self.assertIn("Not Found", str(raised.exception))


if __name__ == "__main__":
    unittest.main()

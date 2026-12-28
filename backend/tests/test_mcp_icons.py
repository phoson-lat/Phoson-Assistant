import base64
import ipaddress
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from backend.mcp_servers import icons

PNG = b"\x89PNG\r\n\x1a\n" + b"0" * 20


class IconTests(unittest.TestCase):
    def test_only_images_are_kept_and_named_by_their_bytes(self):
        url = "data:image/jpeg;base64," + base64.b64encode(PNG).decode()
        self.assertTrue(icons.check(url).startswith("data:image/png;base64,"))
        for bad in ("https://example.com/a.png", "data:text/html;base64,PGh0bWw+",
                    "data:image/png;base64," + base64.b64encode(b"<html>").decode(),
                    "data:image/png;base64," + base64.b64encode(PNG + b"0" * icons.MAX_ICON).decode(), "data:image/png;base64,!!"):
            with self.subTest(bad=bad[:40]), self.assertRaises(ValueError):
                icons.check(bad)

    def find(self, url, pages, private=()):
        asked = []

        def get(address, limit, public):
            asked.append((address, public))
            return pages.get(address, b""), address

        def addresses(host):
            return [ipaddress.ip_address("10.0.0.2" if host in private else "93.184.216.34")]

        with patch.object(icons, "_get", get), patch.object(icons, "_addresses", addresses):
            return icons.find(url), asked

    def test_takes_the_icon_the_page_names_then_the_favicon(self):
        found, _ = self.find("https://dok.example.com/api/mcp", {
            "https://dok.example.com/": b'<link rel="shortcut icon" href="/static/i.png">',
            "https://dok.example.com/static/i.png": PNG})
        self.assertTrue(found.startswith("data:image/png"))
        found, _ = self.find("https://dok.example.com/mcp", {"https://dok.example.com/favicon.ico": PNG})
        self.assertIsNotNone(found)

    def test_an_mcp_host_falls_back_to_its_site(self):
        found, asked = self.find("https://mcp.example.com/mcp", {"https://example.com/favicon.ico": PNG})
        self.assertIsNotNone(found)
        self.assertTrue(all(public for _, public in asked))
        _, asked = self.find("https://nas.lan/mcp", {}, private={"nas.lan"})
        self.assertFalse(any(public for _, public in asked))

    def test_a_public_server_cannot_send_the_fetch_inside(self):
        with patch.object(icons, "_addresses", lambda host: [ipaddress.ip_address("10.0.0.2")]), \
                patch.object(icons.httpx, "Client", side_effect=AssertionError("fetched")):
            self.assertEqual(icons._get("https://db.internal/favicon.ico", 10, True)[0], b"")

    def test_connects_to_the_address_it_checked(self):
        sent = []

        def answer(request):
            sent.append(request)
            return icons.httpx.Response(200, content=PNG)

        client = icons.httpx.Client
        with patch.object(icons, "_addresses", lambda host: [ipaddress.ip_address("93.184.216.34")]), \
                patch.object(icons.httpx, "Client", lambda **kwargs: client(transport=icons.httpx.MockTransport(answer))):
            body, address = icons._get("https://dok.example.com:8443/a?b=1", 100, True)
        self.assertEqual((body, address), (PNG, "https://dok.example.com:8443/a?b=1"))
        [request] = sent
        self.assertEqual((str(request.url), request.headers["host"], request.extensions["sni_hostname"]),
                         ("https://93.184.216.34:8443/a?b=1", "dok.example.com:8443", "dok.example.com"))


if __name__ == "__main__":
    unittest.main()

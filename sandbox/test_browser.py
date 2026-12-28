import importlib.util
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

_spec = importlib.util.spec_from_file_location("sandbox_browser", Path(__file__).with_name("browser.py"))
browser = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(browser)


def resolves(*addresses):
    return patch.object(browser.socket, "getaddrinfo",
                        lambda host, port, **kwargs: [(None, None, None, "", (address, port)) for address in addresses])


class AddressTests(unittest.TestCase):
    def test_only_public_addresses_are_reached(self):
        with resolves("93.184.216.34"):
            self.assertEqual(browser.public_address("example.com", 443), "93.184.216.34")
            self.assertEqual(browser.check_url("example.com/a"), "https://example.com/a")
        # A compose service, loopback, cloud metadata, a LAN and a name with one private address.
        for addresses in (["172.18.0.3"], ["127.0.0.1"], ["169.254.169.254"], ["192.168.1.1"], ["::1"],
                          ["fd00::1"], ["::ffff:10.0.0.1"], ["100.64.0.1"], ["93.184.216.34", "10.0.0.1"], []):
            with resolves(*addresses), self.assertRaises(ValueError, msg=str(addresses)):
                browser.public_address("name", 80)

    def test_only_plain_web_addresses_open(self):
        with resolves("93.184.216.34"):
            for url in ("file:///etc/passwd", "chrome://settings", "ftp://example.com", "https://u:p@example.com", "data:text/html,x"):
                with self.assertRaises(ValueError, msg=url):
                    browser.check_url(url)


class PathTests(unittest.TestCase):
    def test_files_stay_in_the_home(self):
        for path in ("../out.mp4", "/etc/x.mp4", "a.txt", "", None):
            with self.assertRaises(ValueError, msg=str(path)):
                browser.inside_home(path, ".mp4")

    def test_a_path_means_the_same_as_in_the_chat_and_nothing_is_overwritten(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(browser, "HOME", Path(folder).resolve()):
            home = browser.HOME
            for path in ("~/a.mp4", "./a.mp4", "/home/phos/a.mp4"):
                self.assertEqual(browser.inside_home(path, ".mp4"), home / "a.mp4")
            (home / "a.mp4").write_bytes(b"mine")
            with self.assertRaisesRegex(ValueError, "already exists"):
                browser.inside_home("a.mp4", ".mp4")


if __name__ == "__main__":
    unittest.main()

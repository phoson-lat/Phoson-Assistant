"""Unit tests for the Telegram client and chat linking."""
import json
import logging
import unittest
from datetime import UTC, datetime, timedelta

import httpx

from backend.models.telegram import TelegramBot
from backend.telegram import linking
from backend.telegram.client import BotApi, TelegramError, valid_token

TOKEN = "123456789:AAH" + "x" * 32


def _api(handler):
    return BotApi(TOKEN, httpx.Client(transport=httpx.MockTransport(handler)))


def _message(chat_id: int, text: str, chat_type: str = "private", update_id: int = 1) -> dict:
    return {"update_id": update_id, "message": {"chat": {"id": chat_id, "type": chat_type},
                                                "from": {"id": chat_id, "first_name": "Ada", "username": "ada"}, "text": text}}


class ClientTests(unittest.TestCase):
    def test_tokens_are_checked_by_shape(self):
        self.assertTrue(valid_token(TOKEN))
        self.assertFalse(valid_token("not-a-token"))
        self.assertFalse(valid_token("123:short"))

    def test_calls_post_json_and_return_the_result(self):
        seen = []

        def handler(request):
            seen.append((request.url.path, json.loads(request.content)))
            return httpx.Response(200, json={"ok": True, "result": [{"update_id": 5}]})

        self.assertEqual(_api(handler).get_updates(5, timeout=1), [{"update_id": 5}])
        self.assertEqual(seen[0][0], f"/bot{TOKEN}/getUpdates")
        self.assertEqual(seen[0][1]["offset"], 5)
        self.assertEqual(seen[0][1]["timeout"], 1)

    def test_failures_never_carry_the_token(self):
        def refused(request):
            return httpx.Response(401, json={"ok": False, "error_code": 401, "description": "Unauthorized"})

        with self.assertRaises(TelegramError) as caught:
            _api(refused).get_me()
        self.assertEqual((caught.exception.status, str(caught.exception)), (401, "Unauthorized"))

        def down(request):
            raise httpx.ConnectError(f"cannot connect to {request.url}")

        with self.assertRaises(TelegramError) as caught:
            _api(down).get_me()
        self.assertEqual(caught.exception.status, 0)
        self.assertNotIn(TOKEN, str(caught.exception))
        self.assertIsNone(caught.exception.__cause__)
        self.assertNotIn(TOKEN, repr(_api(down)))
        self.assertGreaterEqual(logging.getLogger("httpx").level, logging.WARNING)

    def test_rate_limits_say_when_to_retry(self):
        def limited(request):
            return httpx.Response(429, json={"ok": False, "error_code": 429, "description": "Too Many Requests",
                                             "parameters": {"retry_after": 7}})

        with self.assertRaises(TelegramError) as caught:
            _api(limited).send_message(1, "hi")
        self.assertEqual(caught.exception.retry_after, 7)


class LinkingTests(unittest.TestCase):
    def bot(self) -> TelegramBot:
        return TelegramBot(user_id=1, bot_id=9, username="phoson_bot", name="Phoson", token_encrypted="x")

    def test_a_fresh_code_links_the_chat_once(self):
        bot = self.bot()
        now = datetime(2026, 12, 15, tzinfo=UTC)
        code, expires = linking.new_link_code(bot, now)
        self.assertEqual(expires, now + linking.LINK_CODE_TTL)
        self.assertNotIn(code, bot.link_code_digest)
        self.assertEqual(linking.link_url(bot, code), f"https://t.me/phoson_bot?start={code}")

        reply = linking.handle_link(bot, _message(42, f"/start {code}"), now)
        self.assertEqual((reply.chat_id, reply.text), (42, linking.LINKED))
        self.assertEqual((bot.chat_id, bot.chat_name, bot.linked_at), (42, "Ada (@ada)", now))
        self.assertIsNone(bot.link_code_digest)
        # Used once: the same code does not link again.
        self.assertEqual(linking.handle_link(bot, _message(43, f"/start {code}"), now).text, linking.EXPIRED_CODE)

    def test_expired_and_wrong_codes_are_refused(self):
        bot = self.bot()
        now = datetime(2026, 12, 15, tzinfo=UTC)
        code, _ = linking.new_link_code(bot, now)
        self.assertEqual(linking.handle_link(bot, _message(42, "/start wrong"), now).text, linking.EXPIRED_CODE)
        later = now + linking.LINK_CODE_TTL + timedelta(seconds=1)
        self.assertEqual(linking.handle_link(bot, _message(42, f"/start {code}"), later).text, linking.EXPIRED_CODE)
        self.assertIsNone(bot.chat_id)

    def test_a_linked_bot_keeps_its_chat(self):
        bot = self.bot()
        bot.chat_id = 42
        code, _ = linking.new_link_code(bot)
        self.assertEqual(linking.handle_link(bot, _message(7, f"/start {code}")).text, linking.ALREADY_LINKED)
        self.assertEqual(bot.chat_id, 42)

    def test_strangers_are_turned_away_and_the_linked_chat_passes_through(self):
        bot = self.bot()
        bot.chat_id = 42
        self.assertEqual(linking.handle_link(bot, _message(7, "hello")).text, linking.PRIVATE_BOT)
        self.assertIsNone(linking.handle_link(bot, _message(42, "hello")))
        self.assertTrue(linking.is_linked_chat(bot, _message(42, "hello")))
        # Groups get no answer at all.
        self.assertIsNone(linking.handle_link(bot, _message(-100, "hello", chat_type="group")))
        self.assertFalse(linking.is_linked_chat(bot, _message(42, "hello", chat_type="group")))


if __name__ == "__main__":
    unittest.main()


class FormatTests(unittest.TestCase):
    def test_markdown_becomes_the_html_telegram_accepts(self):
        from backend.telegram.format import to_html
        self.assertEqual(to_html("# Plan\n**Bold**, *it*, `a<b` & ~~old~~"),
                         "<b>Plan</b>\n<b>Bold</b>, <i>it</i>, <code>a&lt;b</code> &amp; <s>old</s>")
        self.assertEqual(to_html("- [docs](https://x.dev?a=1&b=2)\n- [report](out/report.html)"),
                         '• <a href="https://x.dev?a=1&amp;b=2">docs</a>\n• report (<code>out/report.html</code>)')
        self.assertEqual(to_html("```python\nif a < b:\n    pass\n```"),
                         '<pre><code class="language-python">if a &lt; b:\n    pass</code></pre>')
        # Files the agent shows live in the web app; arithmetic and snake_case stay as written.
        self.assertEqual(to_html("![Revenue](out/chart.png) 2*3*4 my_var_name"), "🖼 Revenue 2*3*4 my_var_name")
        self.assertEqual(to_html("<script>x</script>"), "&lt;script&gt;x&lt;/script&gt;")

    def test_long_replies_split_between_blocks_and_never_inside_code(self):
        from backend.telegram.format import split
        text = "\n\n".join(f"Paragraph {i} " + "word " * 150 for i in range(10))
        pieces = split(text, size=2000)
        self.assertGreater(len(pieces), 1)
        self.assertTrue(all(len(piece) <= 2000 for piece in pieces))
        self.assertEqual(" ".join(" ".join(pieces).split()), " ".join(text.split()))
        code = "```\n" + "\n".join(f"line {i}" for i in range(600)) + "\n```"
        for piece in split(code, size=1500):
            self.assertEqual(piece.count("```") % 2, 0, piece[:40])

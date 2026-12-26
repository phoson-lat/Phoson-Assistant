import json
import unittest

from backend import suggestions
from backend.telegram import notices


class SuggestionReplyTests(unittest.TestCase):
    def test_well_formed_proposals_are_read_and_the_rest_left_out(self):
        items = [{"title": " Review PRs ", "reason": "You asked twice", "kind": "automation", "request": "List them",
                  "cron": "0 8 * * 1-5"},
                 {"title": "Once", "kind": "action", "request": "Do it", "cron": "0 8 * * *"},
                 {"title": "No request", "kind": "action"}, {"title": "Odd", "kind": "other", "request": "x"}, "text"]
        parsed = suggestions.parse(f"Here they are:\\n```json\\n{json.dumps(items)}\\n```")
        self.assertEqual([(item["title"], item["cron"]) for item in parsed], [("Review PRs", "0 8 * * 1-5"), ("Once", "")])

    def test_a_request_is_kept_as_written_and_never_cut(self):
        items = [{"title": "Search", "kind": "action", "request": 'Find "error  42"\nin the logs'},
                 {"title": "Too long", "kind": "action", "request": "x" * 1001}]
        self.assertEqual([item["request"] for item in suggestions.parse(json.dumps(items))], ['Find "error  42"\nin the logs'])

    def test_a_reply_without_a_list_proposes_nothing(self):
        for reply in ("NOTHING", "[]", "[not json]", '{"title": "x"}'):
            self.assertEqual(suggestions.parse(reply), [], reply)

    def test_telegram_buttons_name_the_suggestion_and_escape_it(self):
        row = notices.suggestion_markup(7)["inline_keyboard"][0]
        self.assertEqual([notices.parse_callback(button["callback_data"]) for button in row], [("sg", 7, "a"), ("sg", 7, "r")])
        self.assertIn("&lt;b&gt;", notices.suggestion_text("<b>", "r", "action", "x"))
        self.assertIn("rm -rf", notices.suggestion_text("Tidy", "r", "action", "rm -rf ~/logs"))


if __name__ == "__main__":
    unittest.main()

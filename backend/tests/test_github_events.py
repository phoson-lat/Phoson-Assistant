"""GitHub task filters: which pull request events wake a task."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from backend.github.events import MAX_BODY_CHARS, delivery_summary, event_message, matches, mentions, parse_event


def pull_request(**pr):
    payload = {"action": "opened", "repository": {"full_name": "octo/api"},
               "pull_request": {"number": 3, "user": {"login": "dev", "type": "User"}, "base": {"ref": "main"},
                                "draft": False, "labels": [{"name": "Backend"}], **pr}}
    return parse_event("pull_request", payload, "phoson")


class GitHubEventTests(unittest.TestCase):
    def test_filters(self):
        event = pull_request()
        base = {"repositories": ["octo/api"]}
        cases = [
            (base, True), ({"repositories": ["octo/web"]}, False),
            ({**base, "base_branches": ["Main"]}, True), ({**base, "base_branches": ["develop"]}, False),
            ({**base, "labels": ["backend", "frontend"]}, True), ({**base, "labels": ["frontend"]}, False),
            ({**base, "ignore_authors": ["DEV"]}, False),
        ]
        for filters, expected in cases:
            with self.subTest(filters=filters):
                self.assertIs(matches(filters, event), expected)
        self.assertFalse(matches(base, pull_request(draft=True)))
        self.assertTrue(matches({**base, "include_drafts": True}, pull_request(draft=True)))
        bot = pull_request(user={"login": "renovate[bot]", "type": "Bot"})
        self.assertFalse(matches(base, bot))
        self.assertTrue(matches({**base, "ignore_bots": False}, bot))

    def test_mentions_need_the_whole_name(self):
        self.assertTrue(mentions("hey @Phoson, look", "phoson"))
        for body in ("hey @phoson-dev", "mail@phoson", "phoson"):
            with self.subTest(body=body):
                self.assertFalse(mentions(body, "phoson"))

    def test_mentions_skip_pull_request_filters_unless_turned_off(self):
        payload = {"action": "created", "repository": {"full_name": "octo/api"},
                   "issue": {"number": 3, "pull_request": {}}, "comment": {"body": "@phoson review", "user": {"login": "dev"}}}
        event = parse_event("issue_comment", payload, "phoson")
        self.assertTrue(matches({"repositories": ["octo/api"], "labels": ["frontend"]}, event))
        self.assertFalse(matches({"repositories": ["octo/api"], "mentions": False}, event))
        # The answer is tied to the comment and notifies whoever asked; other events ask for neither.
        self.assertIn("starting with @dev, then a short quote", event_message("Review.", event))
        self.assertNotIn("starting with @", event_message("Review.", pull_request()))
        # A comment on an issue, not a pull request, wakes nothing.
        self.assertIsNone(parse_event("issue_comment", {**payload, "issue": {"number": 3}}, "phoson"))


    def test_delivery_summaries_are_bounded_and_cover_issues_and_comments(self):
        pr = {"action": "closed", "pull_request": {
            "number": 7, "title": "Fix billing", "user": {"login": "dependabot[bot]", "type": "Bot"}, "author_association": "NONE",
            "labels": [{"name": "deps"}, {"oops": 1}], "body": "x" * (MAX_BODY_CHARS + 50), "base": {"ref": "main"}, "draft": True}}
        summary = delivery_summary("pull_request", pr)
        self.assertEqual(summary["action"], "closed")
        self.assertEqual((summary["pull_request"]["author"], summary["pull_request"]["author_is_bot"]), ("dependabot[bot]", True))
        self.assertEqual(summary["pull_request"]["labels"], ["deps"])
        self.assertEqual(len(summary["pull_request"]["body"]), MAX_BODY_CHARS)
        self.assertEqual((summary["pull_request"]["base"], summary["pull_request"]["draft"]), ("main", True))

        comment = {"action": "created", "issue": {"number": 2, "title": "Crash", "user": {"login": "ana"}},
                   "comment": {"body": "same here", "user": {"login": "leo", "type": "User"}}}
        summary = delivery_summary("issue_comment", comment)
        self.assertEqual((summary["issue"]["title"], summary["comment"]["author"], summary["comment"]["body"]), ("Crash", "leo", "same here"))
        self.assertEqual(delivery_summary("issues", {"action": "opened", "issue": {"title": "Bug"}})["issue"]["title"], "Bug")

        self.assertIsNone(delivery_summary("ping", {"zen": "hi"}))
        self.assertIsNone(delivery_summary("pull_request", {"action": "opened", "pull_request": "nope"}))

if __name__ == "__main__":
    unittest.main()

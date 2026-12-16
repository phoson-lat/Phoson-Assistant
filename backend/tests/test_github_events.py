"""GitHub task filters: which pull request events wake a task."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from backend.github.events import matches, mentions, parse_event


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
        # A comment on an issue, not a pull request, wakes nothing.
        self.assertIsNone(parse_event("issue_comment", {**payload, "issue": {"number": 3}}, "phoson"))


if __name__ == "__main__":
    unittest.main()

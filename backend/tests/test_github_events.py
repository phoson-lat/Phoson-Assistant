"""GitHub task filters: which pull request events wake a task."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from backend.events import pipeline
from backend.events.event import MAX_BODY_CHARS
from backend.github.events import MENTION, guidance, matches, mentions, to_event, wakes


def pull_request(**pr):
    payload = {"action": "opened", "repository": {"full_name": "octo/api"},
               "pull_request": {"number": 3, "user": {"login": "dev", "type": "User"}, "base": {"ref": "main"},
                                "draft": False, "labels": [{"name": "Backend"}], **pr}}
    return to_event("pull_request", payload, "d-1", "phoson")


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

    def test_every_label_counts_for_filters(self):
        event = pull_request(labels=[{"name": f"l{i}"} for i in range(30)] + [{"name": "backend"}])
        self.assertTrue(matches({"repositories": ["octo/api"], "labels": ["backend"]}, event))

    def test_runs_queued_before_the_upgrade_are_recognised(self):
        self.assertEqual(pipeline._subject({"github": {"repository": "octo/api", "number": 5}}), ("github", "octo/api#5"))
        self.assertEqual(pipeline._subject({"trigger": "webhook"}), (None, None))

    def test_mentions_need_the_whole_name(self):
        self.assertTrue(mentions("hey @Phoson, look", "phoson"))
        for body in ("hey @phoson-dev", "mail@phoson", "phoson"):
            with self.subTest(body=body):
                self.assertFalse(mentions(body, "phoson"))

    def test_mentions_skip_pull_request_filters_unless_turned_off(self):
        payload = {"action": "created", "repository": {"full_name": "octo/api"},
                   "issue": {"number": 3, "pull_request": {}}, "comment": {"body": "@phoson review", "user": {"login": "dev"}}}
        event = to_event("issue_comment", payload, "d-2", "phoson")
        self.assertTrue(matches({"repositories": ["octo/api"], "labels": ["frontend"]}, event))
        self.assertFalse(matches({"repositories": ["octo/api"], "mentions": False}, event))
        # The answer is tied to the comment and notifies whoever asked; other events ask for neither.
        self.assertIn("starting with @dev, then a short quote", pipeline.message("Review.", event, guidance(event)))
        self.assertNotIn("starting with @", pipeline.message("Review.", pull_request(), guidance(pull_request())))
        # A comment on an issue, not a pull request, wakes nothing.
        self.assertEqual((event.type, event.subject, event.coalesce), (MENTION, "octo/api#3", False))
        self.assertFalse(wakes(to_event("issue_comment", {**payload, "issue": {"number": 3}}, "d-3", "phoson")))


    def test_every_delivery_becomes_a_bounded_event(self):
        pr = {"action": "closed", "repository": {"full_name": "octo/api"}, "pull_request": {
            "number": 7, "title": "Fix billing", "user": {"login": "dependabot[bot]", "type": "Bot"}, "author_association": "NONE",
            "labels": [{"name": "deps"}, {"oops": 1}], "body": "x\x00" + "x" * MAX_BODY_CHARS, "base": {"ref": "main"}, "draft": True}}
        event = to_event("pull_request", pr, "d-4", "phoson")
        self.assertEqual((event.type, wakes(event)), ("github.pull_request.closed", False))
        self.assertEqual((event.actor.name, event.actor.is_bot), ("dependabot[bot]", True))
        self.assertEqual((event.attributes["labels"], event.attributes["base"], event.attributes["draft"]), (["deps"], "main", True))
        self.assertNotIn("\x00", event.body)
        self.assertLessEqual(len(event.body), MAX_BODY_CHARS)

        comment = {"action": "created", "issue": {"number": 2, "title": "Crash", "user": {"login": "ana"}},
                   "comment": {"body": "same here", "user": {"login": "leo", "type": "User"}}}
        event = to_event("issue_comment", comment, "d-5", "phoson")
        self.assertEqual((event.title, event.actor.name, event.body), ("Crash", "leo", "same here"))

        for name, payload in (("ping", {"zen": "hi"}), ("pull_request", {"action": "opened", "pull_request": "nope"})):
            event = to_event(name, payload, "d-6", "phoson")
            self.assertEqual((event.subject, event.body, wakes(event)), ("", "", False))

if __name__ == "__main__":
    unittest.main()

"""ask_user: normalizing the questions, checking the answers, and the middleware pausing on them."""
import asyncio
import unittest
from types import SimpleNamespace

from phoson_agent.permissions import ToolBlockedError

from backend.integrations.engine.approval import ApprovalNeeded, PolicyMiddleware
from backend.integrations.engine.questions import format_answers, normalize_questions, validate_answer

ASKED = {"questions": [
    {"id": "db", "header": "Database", "question": "Which database?", "options": [{"id": "pg", "label": "PostgreSQL"}, {"id": "my", "label": "MySQL"}]},
    {"question": "Which extras?", "options": ["Redis", "S3"], "multi_select": True, "allow_other": False},
]}


class QuestionTests(unittest.TestCase):
    def test_questions_are_normalized_with_defaults_and_bounds(self):
        asked = normalize_questions({**ASKED, "title": "Setup"})
        self.assertEqual(asked["title"], "Setup")
        db, extras = asked["questions"]
        self.assertEqual((db["id"], db["header"], db["multi_select"], db["allow_other"]), ("db", "Database", False, True))
        self.assertEqual((extras["id"], extras["header"]), ("q2", "Question 2"))
        self.assertEqual(extras["options"], [{"id": "o1", "label": "Redis", "description": ""}, {"id": "o2", "label": "S3", "description": ""}])
        long = normalize_questions({"questions": [{"question": "x" * 5000, "options": [{"label": "y" * 500}]}]})
        self.assertEqual((len(long["questions"][0]["question"]), len(long["questions"][0]["options"][0]["label"])), (1000, 100))

    def test_malformed_questions_say_what_to_fix(self):
        for args, message in (({}, "1 to 4"), ({"questions": [{"question": "q", "options": []}] }, "1 to 6 options"),
                              ({"questions": [{"options": ["a"]}]}, "question text"),
                              ({"questions": [{"id": "a", "question": "q", "options": ["x"]}] * 2}, "unique")):
            with self.subTest(message=message), self.assertRaisesRegex(ValueError, message):
                normalize_questions(args)

    def test_answers_are_checked_against_the_questions(self):
        asked = normalize_questions(ASKED)
        answer = validate_answer(asked, {"db": {"selected": ["pg"], "other": " "}, "q2": {"selected": ["o1", "o2"]}})
        self.assertEqual(answer, {"db": {"selected": ["pg"], "other": ""}, "q2": {"selected": ["o1", "o2"], "other": ""}})
        self.assertEqual(format_answers(asked, answer),
                         "The user answered:\n- Database (Which database?): PostgreSQL\n- Question 2 (Which extras?): Redis; S3")
        for answers, message in (({"zz": {"selected": ["pg"]}}, "Unknown question"), ({"db": {"selected": ["xx"]}}, "Unknown option"),
                                 ({"db": {"selected": ["pg", "my"]}}, "single choice"), ({"q2": {"other": "GCS"}}, "written answer"),
                                 ({"db": {"selected": []}}, "at least one")):
            with self.subTest(message=message), self.assertRaisesRegex(ValueError, message):
                validate_answer(asked, answers)
        written = validate_answer(asked, {"db": {"other": "SQLite"}})
        self.assertIn("Database (Which database?): Other: SQLite", format_answers(asked, written))

    def test_the_middleware_pauses_on_questions_unless_denied_and_returns_bad_ones(self):
        call = lambda args: SimpleNamespace(tool_name="ask_user", tool_call_id="c1", args=args)
        with self.assertRaises(ApprovalNeeded) as paused:
            asyncio.run(PolicyMiddleware({"ask_user": "allow"}).on_before_tool(call(ASKED)))
        self.assertEqual(paused.exception.tool_args["questions"][1]["id"], "q2")
        with self.assertRaisesRegex(ToolBlockedError, "ask_user was not sent: questions must be"):
            asyncio.run(PolicyMiddleware({}).on_before_tool(call({"questions": []})))
        with self.assertRaises(ToolBlockedError):
            asyncio.run(PolicyMiddleware({"ask_user": "deny"}).on_before_tool(call(ASKED)))


if __name__ == "__main__":
    unittest.main()

"""Storing an agent turn's structured history and replaying it to the engine."""
import unittest

from phoson_llm import Message
from phoson_llm.schemas.inputs import TextBlock, ToolResultBlock, ToolUseBlock

from backend.integrations.engine.turns import (
    MAX_STORED_RESULT_CHARS, STOPPED_NOTE, conversation, deserialize_turn, display_parts, serialize_turn,
)


def _turn():
    return [
        Message(role="assistant", content=[TextBlock("Checking."), ToolUseBlock("c1", "sandbox_exec", {"command": ["ls"]})]),
        Message(role="user", content=[ToolResultBlock("c1", "a.txt", False)]),
        Message(role="assistant", content="There is one file.", reasoning="ls showed it"),
    ]


class TurnTests(unittest.TestCase):
    def test_a_turn_round_trips_with_tool_calls_results_and_reasoning(self):
        stored = serialize_turn(_turn())
        self.assertEqual(stored[0]["content"][1], {"type": "tool_use", "id": "c1", "name": "sandbox_exec", "args": {"command": ["ls"]}})
        restored = deserialize_turn(stored)
        self.assertEqual(restored, _turn())

    def test_long_tool_results_are_clipped(self):
        stored = serialize_turn([Message(role="user", content=[ToolResultBlock("c1", "x" * (MAX_STORED_RESULT_CHARS + 50))])])
        result = stored[0]["content"][0]["result"]
        self.assertTrue(result.startswith("x" * MAX_STORED_RESULT_CHARS))
        self.assertIn("50 characters omitted", result)

    def test_the_conversation_expands_turns_and_falls_back_to_plain_text(self):
        messages = conversation([
            {"role": "user", "content": "list files"},
            {"role": "assistant", "content": "There is one file.", "turn": serialize_turn(_turn()), "stopped": False},
            {"role": "user", "content": "thanks"},
            {"role": "assistant", "content": "Old reply", "turn": None, "stopped": False},
        ])
        self.assertEqual([m.role for m in messages], ["user", "assistant", "user", "assistant", "user", "assistant"])
        self.assertEqual(messages[1:4], _turn())
        self.assertEqual(messages[5].content, "Old reply")

    def test_a_stopped_turn_ends_with_the_partial_text_and_a_note(self):
        tool_call, tool_result = serialize_turn(_turn()[:2])
        messages = conversation([
            {"role": "user", "content": "go"},
            {"role": "assistant", "content": "Checking. Half", "stopped": True,
             "turn": [tool_call, tool_result, {"role": "assistant", "content": "Half"}]},
        ])
        self.assertEqual(messages[-1], Message(role="assistant", content="Half\n\n" + STOPPED_NOTE))
        self.assertEqual(messages[1:3], _turn()[:2])

    def test_a_stopped_turn_after_a_tool_call_gets_an_assistant_note(self):
        tool_call, tool_result = serialize_turn(_turn()[:2])
        messages = conversation([{"role": "assistant", "content": "", "stopped": True, "turn": [tool_call, tool_result]}])
        self.assertEqual(messages[-1], Message(role="assistant", content=STOPPED_NOTE))

    def test_a_failed_turn_keeps_its_work_and_says_why_it_ended(self):
        tool_call, tool_result = serialize_turn(_turn()[:2])
        messages = conversation([{"role": "assistant", "content": "", "failure": "Provider timed out", "turn": [tool_call, tool_result]}])
        self.assertEqual(messages[:2], _turn()[:2])
        self.assertEqual(messages[-1].content, "[This reply failed here (Provider timed out). Anything not shown above was not done.]")

    def test_a_stopped_reply_without_a_turn_keeps_its_text(self):
        [message] = conversation([{"role": "assistant", "content": "Partial", "stopped": True, "turn": None}])
        self.assertEqual(message.content, "Partial\n\n" + STOPPED_NOTE)

    def test_display_parts_show_text_and_tool_calls_in_order(self):
        parts = display_parts(serialize_turn(_turn()))
        self.assertEqual(parts, [
            {"kind": "text", "text": "Checking."},
            {"kind": "tool", "tool": {"callId": "c1", "tool": "sandbox_exec", "status": "completed",
                                      "args": '{"command": ["ls"]}', "argsTruncated": False,
                                      "result": "a.txt", "resultTruncated": False}},
            {"kind": "text", "text": "There is one file."},
        ])

    def test_display_parts_mark_cancelled_and_unanswered_calls_and_skip_plain_replies(self):
        stopped = serialize_turn([
            Message(role="assistant", content=[ToolUseBlock("c1", "a", {}), ToolUseBlock("c2", "b", {})]),
            Message(role="user", content=[ToolResultBlock("c1", "Tool execution cancelled by user.", True)]),
        ])
        [first, second] = [part["tool"] for part in display_parts(stopped)]
        self.assertEqual((first["status"], first["error"]), ("failed", "Tool execution cancelled by user."))
        self.assertEqual((second["status"], second["error"]), ("failed", "Stopped before it finished."))
        self.assertIsNone(display_parts([{"role": "assistant", "content": "Just text"}]))
        self.assertIsNone(display_parts(None))


    def test_refused_calls_read_as_the_user_should_see_them(self):
        from backend.integrations.engine.approval import REJECTED_RESULT, denied_result
        stored = serialize_turn([
            Message(role="assistant", content=[ToolUseBlock("c1", "a", {}), ToolUseBlock("c2", "b", {})]),
            Message(role="user", content=[ToolResultBlock("c1", REJECTED_RESULT, True)]),
            Message(role="user", content=[ToolResultBlock("c2", denied_result("b"), True)]),
        ])
        self.assertEqual([part["tool"]["error"] for part in display_parts(stored)],
                         ["Rejected by you", "Blocked by your tool policy"])

if __name__ == "__main__":
    unittest.main()

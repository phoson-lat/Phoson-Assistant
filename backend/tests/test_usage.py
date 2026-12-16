import sys
import unittest
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace

_BACKEND_ROOT = str(Path(__file__).resolve().parents[1])
if _BACKEND_ROOT not in sys.path:
    sys.path.insert(0, _BACKEND_ROOT)

from backend.integrations.engine import _usage
from backend.usage import billing, cost_known


class UsageTests(unittest.TestCase):
    def test_billing_follows_the_provider(self):
        self.assertEqual(billing("chatgpt"), "subscription")
        self.assertEqual(billing("ollama"), "local")
        self.assertEqual(billing("vllm"), "local")
        self.assertEqual(billing("anthropic"), "api")

    def test_only_per_token_models_can_lack_a_price(self):
        self.assertTrue(cost_known("chatgpt", "gpt-5", 0.0))
        self.assertTrue(cost_known("ollama", "llama3", 0.0))
        self.assertTrue(cost_known("anthropic", "anything", 0.01))
        self.assertTrue(cost_known("openrouter", "some/free-model", 0.0))
        self.assertTrue(cost_known("anthropic", "claude-opus-5-5", 0.0))
        self.assertFalse(cost_known("openai", "no-such-model-xyz", 0.0))

    def test_engine_steps_become_usage_events(self):
        now = datetime.now(timezone.utc)
        tool = SimpleNamespace(kind="tool", usage=None, model=None, cost_usd=0.0)
        self.assertIsNone(_usage(tool))
        step = SimpleNamespace(kind="llm", model="m", cost_usd=0.5, started_at=now,
                               usage=SimpleNamespace(input=10, output=4, cache_read=2, cache_write=1))
        self.assertEqual(_usage(step), {"type": "usage", "model": "m", "input_tokens": 10, "output_tokens": 4,
                                        "cache_read_tokens": 2, "cache_write_tokens": 1, "cost_usd": 0.5,
                                        "reported": True})
        failed = SimpleNamespace(kind="llm", model="m", cost_usd=0.0, usage=None)
        self.assertEqual((_usage(failed)["input_tokens"], _usage(failed)["reported"]), (0, False))


if __name__ == "__main__":
    unittest.main()

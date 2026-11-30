import unittest
from datetime import datetime, timezone
from uuid import UUID

from pydantic import ValidationError

from backend.events import EventEnvelope, InMemoryEventManager


class EventEnvelopeTests(unittest.TestCase):
    def test_defaults_and_json_values(self):
        first = EventEnvelope(source="service", type="created", payload={"count": 1})
        second = EventEnvelope(source="service", type="created", payload={"count": 1})
        self.assertIsInstance(first.id, UUID)
        self.assertNotEqual(first.id, second.id)
        self.assertIsNotNone(first.timestamp.tzinfo)
        self.assertEqual(first.timestamp.utcoffset().total_seconds(), 0)
        self.assertEqual(first.metadata, {})
        self.assertEqual(first.priority, "normal")
        self.assertEqual(first.model_dump(mode="json")["payload"], {"count": 1})

    def test_required_validations(self):
        for value in ("", "  "):
            with self.subTest(value=value), self.assertRaises(ValidationError):
                EventEnvelope(source=value, type="created", payload={})
            with self.subTest(value=value), self.assertRaises(ValidationError):
                EventEnvelope(source="service", type=value, payload={})
        with self.assertRaises(ValidationError):
            EventEnvelope(source="service", type="created", payload={}, timestamp=datetime.now())
        with self.assertRaises(ValidationError):
            EventEnvelope(source="service", type="created", payload={"bad": object()})
        with self.assertRaises(ValidationError):
            EventEnvelope(source="service", type="created", payload={"bad": float("nan")})


class InMemoryEventManagerTests(unittest.IsolatedAsyncioTestCase):
    def event(self, event_type="kind"):
        return EventEnvelope(source="test", type=event_type, payload={})

    async def test_exact_type_order_duplicate_and_unsubscribe(self):
        manager = InMemoryEventManager()
        calls = []

        async def first(event):
            calls.append("first")

        async def second(event):
            calls.append("second")

        manager.subscribe("kind", first)
        manager.subscribe("kind", first)
        manager.subscribe("kind.child", second)
        manager.subscribe("kind", second)
        await manager.publish(self.event())
        self.assertEqual(calls, ["first", "second"])
        manager.unsubscribe("kind", first)
        manager.unsubscribe("kind", first)
        calls.clear()
        await manager.publish(self.event())
        self.assertEqual(calls, ["second"])

    async def test_subscription_mutations_apply_to_next_publish(self):
        manager = InMemoryEventManager()
        calls = []

        async def late(event):
            calls.append("late")

        async def mutate(event):
            calls.append("mutate")
            manager.unsubscribe("kind", mutate)
            manager.subscribe("kind", late)

        manager.subscribe("kind", mutate)
        await manager.publish(self.event())
        self.assertEqual(calls, ["mutate"])
        await manager.publish(self.event())
        self.assertEqual(calls, ["mutate", "late"])

    async def test_handler_exception_propagates_and_stops_dispatch(self):
        manager = InMemoryEventManager()
        calls = []

        async def fail(event):
            calls.append("fail")
            raise RuntimeError("handler failed")

        async def later(event):
            calls.append("later")

        manager.subscribe("kind", fail)
        manager.subscribe("kind", later)
        with self.assertRaisesRegex(RuntimeError, "handler failed"):
            await manager.publish(self.event())
        self.assertEqual(calls, ["fail"])


if __name__ == "__main__":
    unittest.main()

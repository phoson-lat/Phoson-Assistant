"""Async in-memory event dispatch; intentionally not a durable event bus."""

from collections import defaultdict
from collections.abc import Awaitable, Callable
from typing import Protocol

from backend.events.envelope import EventEnvelope

EventHandler = Callable[[EventEnvelope], Awaitable[None]]


class EventManager(Protocol):
    """Interface for publishing envelopes and managing exact-type handlers."""

    def subscribe(self, event_type: str, handler: EventHandler) -> None: ...

    def unsubscribe(self, event_type: str, handler: EventHandler) -> None: ...

    async def publish(self, event: EventEnvelope) -> None: ...


class InMemoryEventManager:
    """Dispatch sequentially to a snapshot of handlers subscribed to exact type.

    Duplicate registrations are ignored. Unsubscribing a missing handler is a
    no-op. Handler exceptions propagate and stop delivery to later handlers.
    Events and subscriptions are held only in process memory: there is no
    persistence, retry, or delivery guarantee.
    """

    def __init__(self) -> None:
        self._handlers: dict[str, list[EventHandler]] = defaultdict(list)

    def subscribe(self, event_type: str, handler: EventHandler) -> None:
        handlers = self._handlers[event_type]
        if handler not in handlers:
            handlers.append(handler)

    def unsubscribe(self, event_type: str, handler: EventHandler) -> None:
        handlers = self._handlers.get(event_type)
        if handlers is None:
            return
        try:
            handlers.remove(handler)
        except ValueError:
            return
        if not handlers:
            del self._handlers[event_type]

    async def publish(self, event: EventEnvelope) -> None:
        for handler in tuple(self._handlers.get(event.type, ())):
            await handler(event)

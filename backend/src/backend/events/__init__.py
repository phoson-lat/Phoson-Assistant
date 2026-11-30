"""Event envelope and in-memory asynchronous dispatch primitives."""

from backend.events.envelope import EventEnvelope
from backend.events.manager import EventHandler, EventManager, InMemoryEventManager

__all__ = ["EventEnvelope", "EventHandler", "EventManager", "InMemoryEventManager"]

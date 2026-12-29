import inspect
import unittest
from types import SimpleNamespace
from unittest.mock import ANY, AsyncMock, Mock, patch

from backend.agents.system_prompt import SYSTEM_PROMPT
from backend.integrations.engine import EngineConfig, EngineRuntime
from backend.integrations.engine.clock import CLOCK_PROMPT
from backend.integrations.engine.sandbox_tools import (
    ROOT_PROMPT, SANDBOX_OFFLINE_PROMPT, SANDBOX_ONLINE_PROMPT, SANDBOX_PROMPT,
)


class EngineRuntimeTests(unittest.IsolatedAsyncioTestCase):
    def test_installed_api_and_config(self):
        from phoson_agent import AgentEngine
        from phoson_llm import build_chat
        self.assertEqual(tuple(inspect.signature(build_chat).parameters)[:3], ("provider", "api_key", "base_url"))
        self.assertIn("tools", inspect.signature(AgentEngine).parameters)
        with self.assertRaises(ValueError):
            EngineConfig.from_env({})

    async def test_stream_maps_token_events_and_falls_back_to_final(self):
        from phoson_agent import AgentDoneEvent, AgentTokenEvent
        async def events(items):
            for item in items:
                yield item
        done = AgentDoneEvent(result=SimpleNamespace(final_content="answer"))
        engine = SimpleNamespace(stream=Mock(return_value=events([AgentTokenEvent(content="hi"), done])))
        runtime = EngineRuntime(engine, None, "m")
        self.assertEqual([part async for part in runtime.stream([{"role": "user", "content": "x"}])], ["hi"])
        self.assertEqual(engine.stream.call_args.args[1].system, SYSTEM_PROMPT)
        engine.stream.return_value = events([done])
        self.assertEqual([part async for part in runtime.stream([])], ["answer"])

    async def test_requests_carry_the_chosen_reasoning_effort(self):
        from phoson_agent import AgentDoneEvent
        async def events():
            yield AgentDoneEvent(result=SimpleNamespace(final_content="ok"))
        engine = SimpleNamespace(stream=Mock(side_effect=lambda *args: events()))
        self.assertEqual([part async for part in EngineRuntime(engine, None, "m", reasoning_effort="xhigh").stream([])], ["ok"])
        self.assertEqual(engine.stream.call_args.args[1].reasoning_effort, "xhigh")
        # Unknown levels and auto leave it to the model.
        for value in ("huge", None):
            [part async for part in EngineRuntime(engine, None, "m", reasoning_effort=value).stream([])]
            self.assertIsNone(engine.stream.call_args.args[1].reasoning_effort)

    async def test_stream_events_exposes_tool_lifecycle_with_details(self):
        from phoson_agent import AgentDoneEvent, AgentToolComposingEvent, AgentToolStartEvent, AgentToolDoneEvent
        async def events():
            yield AgentToolComposingEvent(index=0, tool_name="", args_chunk="{")
            yield AgentToolComposingEvent(index=0, tool_name="sandbox_exec", args_chunk='"com')
            yield AgentToolComposingEvent(index=0, tool_name="sandbox_exec", args_chunk='mand"')
            yield AgentToolStartEvent(index=0, tool_name="sandbox_exec", tool_call_id="c1", args={"command": ["ls"]})
            yield AgentToolDoneEvent(index=0, tool_name="sandbox_exec", tool_call_id="c1", result="ok", duration_ms=12)
            yield AgentToolComposingEvent(index=0, tool_name="sandbox_exec", args_chunk="{")
            yield AgentDoneEvent(result=SimpleNamespace(final_content="done"))
        engine = SimpleNamespace(stream=Mock(return_value=events()))
        runtime = EngineRuntime(engine, None, "m")
        result = [event async for event in runtime.stream_events([])]
        self.assertEqual(result, [
            {"type": "tool.composing", "index": 0, "tool": ""},
            {"type": "tool.composing", "index": 0, "tool": "sandbox_exec"},
            {"type": "tool.started", "tool": "sandbox_exec", "call_id": "c1", "index": 0, "label": None,
             "args": {"command": ["ls"]}},
            {"type": "tool.completed", "tool": "sandbox_exec", "call_id": "c1", "index": 0, "label": None,
             "success": True, "duration_ms": 12, "result": "ok", "error": None},
            # Indexes restart each model turn, so a new composition is forwarded again.
            {"type": "tool.composing", "index": 0, "tool": "sandbox_exec"},
            "done",
        ])

    async def test_opt_in_tool_is_wired_and_prompted_and_closed(self):
        chat, engine = object(), object()
        tool = SimpleNamespace(name="bash", handler=SimpleNamespace(close=Mock()))
        with patch("backend.integrations.engine.build_chat", return_value=chat), patch(
            "backend.integrations.engine._workspace_tools", return_value=([tool], False, False)
        ), patch("backend.integrations.engine.AgentEngine", return_value=engine) as factory:
            runtime = EngineRuntime.from_config(EngineConfig("m", "k", "openai", "url"))
            factory.assert_called_once_with(chat=chat, tools=[tool, ANY], middlewares=ANY, max_iterations=ANY)  # ANY: the clock
            self.assertIn(SANDBOX_PROMPT, runtime._system_prompt(sandbox_enabled=bool(runtime._tools)))
            await runtime.aclose()
            tool.handler.close.assert_called_once_with()

    async def test_denied_tools_are_left_out_and_policies_reach_the_middleware(self):
        from backend.integrations.engine.approval import PolicyMiddleware
        chat, engine = object(), object()
        tool = SimpleNamespace(name="bash", handler=SimpleNamespace(close=Mock()))
        memory = SimpleNamespace(name="update_memory", handler=SimpleNamespace(close=Mock()))
        config = EngineConfig("m", "k", "openai", "url", user_id=7, agent_id=3, allow_task_creation=False,
                              tool_policies={"bash": "deny", "update_memory": "ask"})
        with patch("backend.integrations.engine.build_chat", return_value=chat), patch(
            "backend.integrations.engine._workspace_tools", return_value=([tool], False, False)
        ), patch("backend.integrations.engine.update_memory_tool", return_value=memory), patch(
            "backend.integrations.engine.AgentEngine", return_value=engine
        ) as factory:
            runtime = EngineRuntime.from_config(config)
        [middleware] = factory.call_args.kwargs["middlewares"]
        self.assertIsInstance(middleware, PolicyMiddleware)
        self.assertEqual([item.name for item in factory.call_args.kwargs["tools"]], ["current_time", "update_memory"])
        self.assertFalse(runtime._sandbox_enabled)
        self.assertEqual((runtime.policy("update_memory"), runtime.policy("other")), ("ask", "allow"))

    async def test_root_is_prompted_only_when_the_sandbox_offers_it(self):
        tool = SimpleNamespace(name="bash", handler=SimpleNamespace(close=Mock()))
        for root in (False, True):
            with patch("backend.integrations.engine.build_chat", return_value=object()), patch(
                "backend.integrations.engine._workspace_tools", return_value=([tool], root, False)
            ), patch("backend.integrations.engine.AgentEngine", return_value=object()):
                runtime = EngineRuntime.from_config(EngineConfig("m", "k", "openai", "url", allow_task_creation=False))
            prompt = runtime._prompt(None)
            self.assertIn(SANDBOX_PROMPT, prompt)
            self.assertEqual(ROOT_PROMPT in prompt, root)
            # Root commands ask even when bash is allowed.
            self.assertEqual(runtime.policy("bash", {"command": "id", "as_root": True}), "ask")

    async def test_task_creation_tool_is_wired_only_when_allowed(self):
        from backend.tasks.tool import TASK_CREATION_PROMPT
        chat, engine = object(), object()
        tool = SimpleNamespace(name="create_task", handler=SimpleNamespace(close=Mock()))
        agent_tool = SimpleNamespace(name="create_agent", handler=SimpleNamespace(close=Mock()))
        config = EngineConfig("m", "k", "openai", "url", user_id=7, conversation_id=8)
        with patch("backend.integrations.engine.build_chat", return_value=chat), patch(
            "backend.integrations.engine._workspace_tools", return_value=([], False, False)
        ), patch("backend.integrations.engine.create_task_tool", return_value=tool) as factory, patch(
            "backend.integrations.engine.create_agent_tool", return_value=agent_tool
        ) as agent_factory, patch(
            "backend.integrations.engine.configuration_tools", return_value=[]
        ) as configuration, patch("backend.integrations.engine._skill_tools", return_value=([], [])), patch(
            "backend.integrations.engine.note_tools", return_value=[]
        ), patch(
            "backend.integrations.engine.AgentEngine", return_value=engine
        ) as engine_factory:
            runtime = EngineRuntime.from_config(config)
            factory.assert_called_once_with(user_id=7, conversation_id=8)
            agent_factory.assert_called_once_with(user_id=7, conversation_id=8)
            configuration.assert_called_once_with(user_id=7, conversation_id=8)
            engine_factory.assert_called_once_with(chat=chat, tools=[tool, agent_tool, ANY], middlewares=ANY, max_iterations=ANY)
            prompt = runtime._system_prompt(sandbox_enabled=runtime._sandbox_enabled,
                                            task_tool_enabled=runtime._task_tool_enabled)
            self.assertIn(TASK_CREATION_PROMPT, prompt)
            self.assertNotIn(SANDBOX_PROMPT, prompt)
            await runtime.aclose()
            tool.handler.close.assert_called_once_with()

        with patch("backend.integrations.engine.build_chat", return_value=chat), patch(
            "backend.integrations.engine._workspace_tools", return_value=([], False, False)
        ), patch("backend.integrations.engine.create_task_tool") as factory, patch(
            "backend.integrations.engine.create_agent_tool"
        ) as agent_factory, patch(
            "backend.integrations.engine.configuration_tools"
        ) as configuration, patch("backend.integrations.engine._skill_tools", return_value=([], [])), patch(
            "backend.integrations.engine.AgentEngine", return_value=engine
        ) as engine_factory:
            EngineRuntime.from_config(EngineConfig("m", "k", "openai", "url", user_id=7, conversation_id=8,
                                                   allow_task_creation=False))
            factory.assert_not_called()
            agent_factory.assert_not_called()
            configuration.assert_not_called()
            engine_factory.assert_called_once_with(chat=chat, tools=[ANY], middlewares=ANY, max_iterations=ANY)

    async def test_ollama_config_does_not_pass_api_key(self):
        chat = object()
        with patch("backend.integrations.engine.build_chat", return_value=chat) as build, patch(
            "backend.integrations.engine.AgentEngine", return_value=object()
        ):
            EngineRuntime.from_config(EngineConfig("llama3", "", "ollama", "http://ollama:11434"))
        build.assert_called_once_with("ollama", None, "http://ollama:11434")

    async def test_chatgpt_config_passes_account_id_to_client_constructor(self):
        chat = object()
        with patch("backend.integrations.engine.build_chat", return_value=chat) as build, patch(
            "backend.integrations.engine.AgentEngine", return_value=object()
        ):
            EngineRuntime.from_config(EngineConfig("gpt-test", "oauth-access", "chatgpt", "https://chatgpt.com/backend-api/codex", "acct-42"))
        build.assert_called_once_with("chatgpt", "oauth-access", "https://chatgpt.com/backend-api/codex", account_id="acct-42",
                                      originator="phoson_assistant")

    async def test_web_tools_are_always_offered_and_sandbox_tools_only_when_on(self):
        from backend.integrations.engine import _workspace_tools
        with patch.dict("os.environ", {"SANDBOX_ENABLED": "false"}):
            tools, root, internet = _workspace_tools()
        self.assertEqual(([tool.name for tool in tools], root), (["ask_user", "web_search", "web_fetch"], False))
        env = {"SANDBOX_ENABLED": "true", "SANDBOX_URL": "http://sandbox.invalid:1", "SANDBOX_SECRET": "s"}
        with patch.dict("os.environ", env), patch("backend.integrations.engine.SandboxClient.status",
                                                  return_value={"allow_root": True, "internet": True}):
            tools, root, internet = _workspace_tools()
        self.assertEqual([tool.name for tool in tools][3:], ["bash", "read_file", "write_file", "patch_file", "list_dir", "grep", "glob", "view_image", "send_file"])
        self.assertTrue(root)
        self.assertTrue(internet)
        self.assertIn("as_root", tools[3].parameters["properties"])

    def test_the_prompt_says_whether_the_sandbox_has_internet(self):
        offline = EngineRuntime._system_prompt(sandbox_enabled=True)
        online = EngineRuntime._system_prompt(sandbox_enabled=True, internet_enabled=True)
        self.assertIn(SANDBOX_OFFLINE_PROMPT, offline)
        self.assertNotIn(SANDBOX_ONLINE_PROMPT, offline)
        self.assertIn(SANDBOX_ONLINE_PROMPT, online)
        self.assertNotIn(SANDBOX_ONLINE_PROMPT, EngineRuntime._system_prompt(internet_enabled=True))

    async def test_run_and_close(self):
        chat = SimpleNamespace(aclose=AsyncMock())
        engine = SimpleNamespace(run=AsyncMock(return_value=SimpleNamespace(final_content="answer")))
        with patch("backend.integrations.engine.build_chat", return_value=chat) as build, patch(
            "backend.integrations.engine.AgentEngine", return_value=engine
        ) as factory, patch("backend.integrations.engine._workspace_tools", return_value=([], False, False)):
            runtime = EngineRuntime.from_config(EngineConfig("m", "k", "openai", "url"))
            result = await runtime.run([{"role": "user", "content": "hello"}])
            self.assertEqual(result, "answer")
            await runtime.aclose()
            await runtime.aclose()
            build.assert_called_once_with("openai", "k", "url")
            factory.assert_called_once_with(chat=chat, tools=[ANY], middlewares=ANY, max_iterations=ANY)
            self.assertEqual(engine.run.await_args.args[0][0].content, "hello")
            self.assertEqual(engine.run.await_args.args[1].system, SYSTEM_PROMPT + "\n\n" + CLOCK_PROMPT)
            chat.aclose.assert_awaited_once()
            with self.assertRaises(RuntimeError):
                await runtime.run([])


class StoppedTurnTests(unittest.IsolatedAsyncioTestCase):
    async def test_a_turn_cancelled_mid_tool_keeps_the_call_with_a_cancelled_result(self):
        """With the real engine: stopping during a tool call leaves a well-formed turn to store."""
        import asyncio

        from phoson_agent import AgentEngine, AgentTool
        from phoson_llm.chats.base import BaseLLMChat
        from phoson_llm.schemas.outputs import LLMDoneEvent, LLMStartEvent, TokenEvent, ToolCallEvent, UsageEvent

        class OneToolCall(BaseLLMChat):
            async def stream(self, messages, config, tools=None):
                yield LLMStartEvent()
                yield TokenEvent(content="Checking. ")
                yield ToolCallEvent(index=0, tool_call_id="c1", tool_name="slow", args={})
                yield UsageEvent()
                yield LLMDoneEvent(content="Checking. ", has_tool_calls=True)

        async def slow(args, context=None):
            await asyncio.sleep(60)
            return "never"

        tool = AgentTool(name="slow", description="Slow.", parameters={"type": "object", "properties": {}}, handler=slow)
        runtime = EngineRuntime(AgentEngine(chat=OneToolCall(), tools=[tool]), None, "m", [tool])
        started = asyncio.Event()

        async def consume():
            async for event in runtime.stream_events([{"role": "user", "content": "go"}]):
                if isinstance(event, dict) and event["type"] == "tool.started":
                    started.set()

        work = asyncio.create_task(consume())
        await asyncio.wait_for(started.wait(), 5)
        work.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await work
        turn = runtime.turn_messages()
        self.assertEqual(turn[0]["role"], "assistant")
        self.assertIn({"type": "tool_use", "id": "c1", "name": "slow", "args": {}}, turn[0]["content"])
        self.assertEqual(turn[1]["role"], "user")
        [result] = turn[1]["content"]
        self.assertEqual((result["type"], result["id"]), ("tool_result", "c1"))
        self.assertIn("cancelled", result["result"])

    async def test_a_blocking_sync_tool_does_not_freeze_the_loop_or_the_stop(self):
        """The sandbox handler is synchronous; run inline it would block every other task."""
        import asyncio
        import threading
        import time

        from phoson_agent import AgentEngine, AgentTool
        from phoson_llm.chats.base import BaseLLMChat
        from phoson_llm.schemas.outputs import LLMDoneEvent, LLMStartEvent, ToolCallEvent, UsageEvent

        from backend.integrations.engine import _off_loop

        class OneToolCall(BaseLLMChat):
            async def stream(self, messages, config, tools=None):
                yield LLMStartEvent()
                yield ToolCallEvent(index=0, tool_call_id="c1", tool_name="blocking", args={})
                yield UsageEvent()
                yield LLMDoneEvent(has_tool_calls=True)

        release = threading.Event()

        def blocking(args, context=None):
            release.wait(10)
            return "late"

        blocking.close = Mock()
        tool = _off_loop(AgentTool(name="blocking", description="Blocks.", parameters={"type": "object", "properties": {}}, handler=blocking))
        runtime = EngineRuntime(AgentEngine(chat=OneToolCall(), tools=[tool]), None, "m", [tool])
        started = asyncio.Event()

        async def consume():
            async for event in runtime.stream_events([{"role": "user", "content": "go"}]):
                if isinstance(event, dict) and event["type"] == "tool.started":
                    started.set()

        work = asyncio.create_task(consume())
        await asyncio.wait_for(started.wait(), 5)
        begin = time.monotonic()
        work.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await work
        self.assertLess(time.monotonic() - begin, 2)
        release.set()
        self.assertIn("cancelled", runtime.turn_messages()[1]["content"][0]["result"])
        await runtime.aclose()
        blocking.close.assert_called_once()

    async def test_an_ask_policy_pauses_the_real_engine_before_the_tool_runs(self):
        from phoson_agent import AgentEngine, AgentTool
        from phoson_llm.chats.base import BaseLLMChat
        from phoson_llm.schemas.outputs import LLMDoneEvent, LLMStartEvent, TokenEvent, ToolCallEvent, UsageEvent

        from backend.integrations.engine.approval import CANCELLED_TOOL_RESULT, PolicyMiddleware

        class TwoCalls(BaseLLMChat):
            async def stream(self, messages, config, tools=None):
                yield LLMStartEvent()
                yield TokenEvent(content="On it. ")
                yield ToolCallEvent(index=0, tool_call_id="c1", tool_name="safe", args={})
                yield ToolCallEvent(index=1, tool_call_id="c2", tool_name="risky", args={"path": "/x"})
                yield UsageEvent()
                yield LLMDoneEvent(content="On it. ", has_tool_calls=True)

        ran = []

        def handler(name):
            async def run(args, context=None):
                ran.append(name)
                return f"{name} ok"
            return run

        tools = [AgentTool(name=name, description=name, parameters={"type": "object", "properties": {}}, handler=handler(name))
                 for name in ("safe", "risky")]
        policies = {"risky": "ask"}
        runtime = EngineRuntime(AgentEngine(chat=TwoCalls(), tools=tools, middlewares=[PolicyMiddleware(policies)]),
                                None, "m", tools, policies=policies)
        events = [event async for event in runtime.stream_events([{"role": "user", "content": "go"}])]
        self.assertEqual(events[-1], {"type": "approval.requested", "tool": "risky", "call_id": "c2", "args": {"path": "/x"}})
        # Calls run one by one: the one before the paused call ran; the paused one did not.
        self.assertEqual(ran, ["safe"])
        call, *results = runtime.turn_messages()
        self.assertEqual([item["type"] for item in call["content"]], ["text", "tool_use", "tool_use"])
        answers = {item["id"]: item for entry in results for item in entry["content"]}
        self.assertEqual({key: value["result"] for key, value in answers.items()},
                         {"c1": "safe ok", "c2": CANCELLED_TOOL_RESULT})
        self.assertEqual(await runtime.run_tool("risky", {"path": "/x"}), ("risky ok", False))
        self.assertEqual(await runtime.run_tool("missing", {}), ("Tool 'missing' is not available.", True))


class IterationLimitTests(unittest.TestCase):
    def test_agents_run_until_they_answer_unless_a_limit_is_set(self):
        import sys
        from backend.integrations.engine import max_iterations
        from backend.worker import DEFAULT_RUN_TIMEOUT, run_timeout

        for raw, expected in (("", sys.maxsize), ("0", sys.maxsize), ("-3", sys.maxsize), ("many", sys.maxsize), ("40", 40)):
            with self.subTest(raw=raw):
                self.assertEqual(max_iterations({"PHOSON_AGENT_MAX_ITERATIONS": raw}), expected)
        self.assertEqual(run_timeout({}), DEFAULT_RUN_TIMEOUT)
        self.assertEqual(run_timeout({"PHOSON_AGENT_RUN_TIMEOUT": "0"}), 0)
        self.assertEqual(run_timeout({"PHOSON_AGENT_RUN_TIMEOUT": "90"}), 90)

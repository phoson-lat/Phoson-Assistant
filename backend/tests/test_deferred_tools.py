from unittest.mock import Mock, patch

from phoson_agent import AgentTool
from phoson_llm.schemas.inputs import Message, ToolUseBlock

from backend.integrations import engine
from backend.integrations.engine import EngineConfig, EngineRuntime, deferred


def server_tools(count: int) -> list[AgentTool]:
    return [AgentTool(name=f"mcp_dokploy_project-{n}", description=f"Project action {n}. " + "Detail. " * 60,
                      parameters={"type": "object", "properties": {"id": {"type": "string"}}},
                      handler=lambda args, context=None, _n=n: f"ran {_n}", metadata={}) for n in range(count)]


def runtime(tools: list[AgentTool]) -> EngineRuntime:
    with patch.object(engine, "build_chat", return_value=Mock()), patch.object(engine, "_mcp_tools", return_value=tools), \
            patch.object(engine, "_workspace_tools", return_value=([], False, False)):
        return EngineRuntime.from_config(EngineConfig(model="m", api_key="k", provider="openai"))


def sent(built: EngineRuntime) -> list[str]:
    return [item.name for item in built._engine._tool_catalog.definitions()]


def test_server_tools_are_hidden_until_searched_for():
    built = runtime(server_tools(60))
    names = sent(built)
    assert "discover" in names and not any(name.startswith("mcp_") for name in names)
    assert "mcp_dokploy (60 tools)" in built._prompt({})
    built._engine._tool_catalog.discover("project action 7", limit=1)
    assert len([name for name in sent(built) if name.startswith("mcp_")]) == 1


def test_a_small_catalog_is_sent_whole():
    built = runtime(server_tools(2))
    assert "discover" not in sent(built) and "mcp_dokploy_project-1" in sent(built)
    assert "on demand" not in built._prompt({})


def test_a_later_run_has_what_the_conversation_had_revealed():
    first = runtime(server_tools(60))
    first._engine._tool_catalog.discover("project action", limit=3)
    revealed = sent(first)
    history = [Message(role="assistant", content=[
        ToolUseBlock(tool_call_id="1", tool_name="discover", args={"query": "project action", "limit": 3}),
        ToolUseBlock(tool_call_id="2", tool_name="mcp_dokploy_project-42", args={}),
    ])]
    second = runtime(server_tools(60))
    second._restore_tools(history)
    second._restore_tools(history)
    assert sent(second) == [*revealed, "mcp_dokploy_project-42"]


async def _call(built, name):
    return await built.run_tool(name, {})


def test_an_approved_hidden_tool_still_runs():
    import asyncio

    assert asyncio.run(_call(runtime(server_tools(60)), "mcp_dokploy_project-5")) == ("ran 5", False)


def test_the_budget_can_be_changed_or_turned_off():
    assert deferred.budget({}) == 8000
    assert deferred.budget({"PHOSON_TOOL_BUDGET": "0"}) is None
    assert deferred.budget({"PHOSON_TOOL_BUDGET": "3000"}) == 3000
    assert deferred.budget({"PHOSON_TOOL_BUDGET": "lots"}) == 8000

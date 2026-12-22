"""The MCP runner: starts stdio MCP servers for the server and the worker.

It runs in a container of its own (the mcp-runner service) that holds no secrets or
data and shares a network only with those two, because what it starts is third-party
code. It publishes no port and trusts its callers: the network is the boundary.

Each request starts the program, does one thing and stops it.

    python -m backend.mcp_servers.runner
"""
from __future__ import annotations

import asyncio
import logging
import os
import tempfile

import uvicorn
from mcp import StdioServerParameters
from mcp.client.stdio import stdio_client
from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import JSONResponse
from starlette.routing import Route

from backend.mcp_servers import client

logger = logging.getLogger(__name__)

PORT = 8766
MAX_PROCESSES = 4
STDERR_TAIL = 600
# Passed on to the programs; everything else in the runner's environment stays here.
INHERITED = ("PATH", "HOME", "LANG")

_slots = asyncio.Semaphore(MAX_PROCESSES)


class RunnerError(RuntimeError):
    pass


async def _run(command: list[str], env: dict[str, str], timeout: float, operation):
    if not command:
        raise RunnerError("No command")
    environment = {name: os.environ[name] for name in INHERITED if name in os.environ} | env
    parameters = StdioServerParameters(command=command[0], args=command[1:], env=environment)
    with tempfile.TemporaryFile("w+", errors="replace") as stderr:
        try:
            # The deadline covers the wait for a slot: a caller that gave up must not have
            # its action run later.
            async with asyncio.timeout(timeout), _slots:
                async with stdio_client(parameters, errlog=stderr) as streams, client.open_session(*streams) as session:
                    return await operation(session)
        except TimeoutError:
            reason = "The command did not answer in time"
        except Exception as exc:  # noqa: BLE001 - the program's own output says what went wrong
            logger.info("MCP command %s failed: %s", command[0], type(exc).__name__)
            reason = "The command did not start an MCP server"
        stderr.seek(0)
        output = stderr.read()
        for value in env.values():
            if len(value) >= 4:
                output = output.replace(value, "***")
        output = output.strip()[-STDERR_TAIL:]
        raise RunnerError(f"{reason}: {output}" if output else reason)


async def tools(request: Request) -> JSONResponse:
    body = await request.json()
    try:
        found = await _run(body["command"], body.get("env") or {}, client.STDIO_CONNECT_TIMEOUT, client.session_tools)
    except RunnerError as exc:
        return JSONResponse({"error": str(exc)}, status_code=422)
    return JSONResponse({"tools": found})


async def call(request: Request) -> JSONResponse:
    body = await request.json()

    async def operation(session):
        return await client.session_call(session, body["name"], body.get("arguments") or {})

    try:
        text, is_error = await _run(body["command"], body.get("env") or {}, client.CALL_TIMEOUT, operation)
    except RunnerError as exc:
        # What a failed program printed may hold anything; the model gets only the reason.
        return JSONResponse({"error": str(exc).split(":", 1)[0]}, status_code=422)
    return JSONResponse({"text": text, "is_error": is_error})


async def health(request: Request) -> JSONResponse:
    return JSONResponse({"status": "ok"})


app = Starlette(routes=[Route("/tools", tools, methods=["POST"]), Route("/call", call, methods=["POST"]),
                        Route("/health", health)])


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    uvicorn.run(app, host="0.0.0.0", port=PORT)

"""The tools agents can use, as the user sees them, and their default policy."""
from __future__ import annotations

from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.orm import Session

from backend.mcp_servers import tools as mcp
from backend.models.approval import POLICIES, ToolPolicy


@dataclass(frozen=True)
class ToolInfo:
    name: str
    label: str
    description: str
    group: str
    default: str = "allow"
    # Locked tools always ask: their effects are too consequential to run unattended.
    locked: bool = False


CATALOG: dict[str, ToolInfo] = {tool.name: tool for tool in (
    ToolInfo("bash", "Run commands", "Run shell commands in the isolated sandbox. Commands as root always ask first.", "Sandbox"),
    ToolInfo("read_file", "Read files", "Read text files in the sandbox.", "Sandbox"),
    ToolInfo("write_file", "Write files", "Create or overwrite files in the sandbox.", "Sandbox"),
    ToolInfo("patch_file", "Edit files", "Change part of a file in the sandbox.", "Sandbox"),
    ToolInfo("list_dir", "List folders", "List the folders and files in the sandbox.", "Sandbox"),
    ToolInfo("grep", "Search file contents", "Search the text of files in the sandbox.", "Sandbox"),
    ToolInfo("glob", "Find files", "Find sandbox files by name.", "Sandbox"),
    ToolInfo("view_image", "View images", "Look at images in the sandbox, such as photos you attach.", "Sandbox"),
    ToolInfo("send_file", "Send you files", "Give you a file from the sandbox as a download in the chat.", "Sandbox"),
    ToolInfo("browser", "Browse websites", "Open and read web pages in a browser inside the sandbox. It is not signed in anywhere.", "Web"),
    ToolInfo("browser_interact", "Click and type on websites", "Click and fill in forms in that browser. It never types passwords or card numbers.", "Web"),
    ToolInfo("browser_video", "Record the browsing", "Send you a video of what it did in the browser.", "Web"),
    ToolInfo("web_search", "Search the web", "Search the internet and read the top results.", "Web"),
    ToolInfo("web_fetch", "Open web pages", "Read public web pages. Private and internal addresses are refused.", "Web"),
    ToolInfo("voice_replies", "Change voice replies", "Turn spoken replies on Telegram on or off and set the speaking speed (also used in the web chat), when you ask.", "Agents"),
    ToolInfo("current_time", "Check the time", "Read the current date and time in your timezone.", "Agents"),
    ToolInfo("ask_user", "Ask you questions", "Pause and ask you multiple-choice questions when a decision blocks the work.", "Agents"),
    ToolInfo("github_repositories", "List repositories", "List the repositories the GitHub App is installed on.", "GitHub"),
    ToolInfo("github_pull_requests", "List pull requests", "List the pull requests of those repositories.", "GitHub"),
    ToolInfo("github_pull_request", "Read pull requests", "Read a pull request and its diff on repositories the GitHub App is installed on.", "GitHub"),
    ToolInfo("github_file", "Read repository files", "Read files from repositories the GitHub App is installed on.", "GitHub"),
    ToolInfo("github_pr_discussion", "Read pull request discussions", "Read the reviews and comments already on a pull request.", "GitHub"),
    ToolInfo("github_comment", "Comment on pull requests", "Post comments on pull requests as the GitHub App's bot.", "GitHub"),
    ToolInfo("github_review", "Post reviews", "Post review comments, with inline comments on changed lines, as the GitHub App's bot.", "GitHub"),
    ToolInfo("github_review_verdict", "Approve or request changes", "Approve pull requests or request changes as the GitHub App's bot.", "GitHub", locked=True),
    ToolInfo("create_task", "Create tasks", "Create tasks that agents run now, on a schedule, or from a webhook.", "Agents"),
    ToolInfo("create_agent", "Create agents", "Add a new agent to your team.", "Agents"),
    ToolInfo("view_setup", "Read your setup", "Read your tasks, agents, background checks and connected services.", "Setup"),
    ToolInfo("update_task", "Edit tasks", "Edit, pause or resume your tasks.", "Setup", default="ask", locked=True),
    ToolInfo("update_agent", "Edit agents", "Change an agent's name, role, instructions or goals.", "Setup", default="ask", locked=True),
    ToolInfo("update_background_checks", "Change background checks", "Turn background checks on or off and set what they watch and when.", "Setup", default="ask", locked=True),
    ToolInfo("set_connection_enabled", "Turn connections on or off", "Enable or disable a connected service.", "Setup", default="ask", locked=True),
    ToolInfo("connect_service", "Link to connect a service", "Give you the link where you connect a service yourself.", "Setup"),
    ToolInfo("load_skill", "Use skills", "Read the skills you approved and follow them.", "Skills"),
    ToolInfo("install_skill", "Copy skill files", "Copy the files of a skill you approved into the sandbox, to run its scripts.", "Skills"),
    ToolInfo("propose_skill", "Propose skills", "Write a skill for you to review. Nothing uses it until you approve it.", "Skills"),
    ToolInfo("import_skill", "Import skills", "Download a skill from GitHub for you to review.", "Skills"),
    ToolInfo("keep_note", "Keep a note", "Add something to follow up on to the agent's pending notes.", "Memory"),
    ToolInfo("close_note", "Close a note", "Remove a settled pending note.", "Memory"),
    ToolInfo("read_memory", "Read memory", "Open a topic of an agent's notes.", "Memory"),
    ToolInfo("update_memory", "Update memory", "Change an agent's persistent notes.", "Memory"),
)}


def default_policy(tool_name: str) -> str:
    """Tools from a connected server ask first: nobody here has reviewed what they do."""
    return "ask" if tool_name.startswith(mcp.PREFIX) else "allow"


def effective_policy(tool_name: str, saved: str | None) -> str:
    tool = CATALOG.get(tool_name)
    if tool is not None and tool.locked:
        return "ask"
    if saved in POLICIES:
        return saved
    return tool.default if tool is not None else default_policy(tool_name)


def user_policies(session: Session, user_id: int) -> dict[str, str]:
    """The policy of every catalog tool and connected server's tool for this user."""
    saved = dict(session.execute(select(ToolPolicy.tool_name, ToolPolicy.policy).where(ToolPolicy.user_id == user_id)).all())
    connected = [name for server in mcp.enabled_servers(session, user_id) for name, _ in mcp.server_tools(server)]
    return {name: effective_policy(name, saved.get(name)) for name in [*CATALOG, *connected]}

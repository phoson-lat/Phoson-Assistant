"""Fetch the pull requests and issues of the phoson-lat repositories into data/events.jsonl.

Uses the GitHub CLI (`gh`), so it reads whatever the signed-in account can see. The output
stays local: data/ is ignored by git because some repositories are private.
"""
from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

ORG = "phoson-lat"
DATA = Path(__file__).parent / "data"
MAX_BODY = 4000  # the webhook keeps the same excerpt (backend.github.events.MAX_BODY_CHARS)
MAX_FILES = 100
PR_FIELDS = "number,title,body,author,labels,files,baseRefName,isDraft,createdAt,state,isCrossRepository"
ISSUE_FIELDS = "number,title,body,author,labels,createdAt,state"


def gh(*args: str) -> list | dict:
    return json.loads(subprocess.run(["gh", *args], check=True, capture_output=True, text=True).stdout)


def author(value: dict | None) -> tuple[str, bool]:
    value = value or {}
    return str(value.get("login") or ""), bool(value.get("is_bot"))


def main() -> None:
    DATA.mkdir(exist_ok=True)
    repos = [item["name"] for item in gh("repo", "list", ORG, "--limit", "100", "--json", "name,isArchived") if not item["isArchived"]]
    events = []
    for repo in repos:
        full = f"{ORG}/{repo}"
        for pr in gh("pr", "list", "-R", full, "--state", "all", "--limit", "1000", "--json", PR_FIELDS):
            login, bot = author(pr.get("author"))
            events.append({
                "id": f"{repo}#pr{pr['number']}", "repository": full, "kind": "pull_request", "number": pr["number"],
                "title": pr.get("title") or "", "body": (pr.get("body") or "")[:MAX_BODY], "author": login, "author_is_bot": bot,
                "from_fork": bool(pr.get("isCrossRepository")), "labels": [label["name"] for label in pr.get("labels") or []],
                "files": [item["path"] for item in pr.get("files") or []][:MAX_FILES], "base": pr.get("baseRefName") or "",
                "draft": bool(pr.get("isDraft")), "state": pr.get("state"), "created_at": pr.get("createdAt"),
            })
        for issue in gh("issue", "list", "-R", full, "--state", "all", "--limit", "1000", "--json", ISSUE_FIELDS):
            login, bot = author(issue.get("author"))
            events.append({
                "id": f"{repo}#issue{issue['number']}", "repository": full, "kind": "issue", "number": issue["number"],
                "title": issue.get("title") or "", "body": (issue.get("body") or "")[:MAX_BODY], "author": login, "author_is_bot": bot,
                "from_fork": False, "labels": [label["name"] for label in issue.get("labels") or []], "files": [], "base": "",
                "draft": False, "state": issue.get("state"), "created_at": issue.get("createdAt"),
            })
        print(f"{full}: {sum(1 for e in events if e['repository'] == full)} events", file=sys.stderr)
    with (DATA / "events.jsonl").open("w") as out:
        for event in events:
            out.write(json.dumps(event, ensure_ascii=False) + "\n")
    print(f"{len(events)} events → {DATA / 'events.jsonl'}", file=sys.stderr)


if __name__ == "__main__":
    main()

"""Skills: what is accepted, and that nothing is used before the user approves it."""
import json
import os
import secrets
import sys
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from fastapi.testclient import TestClient
from sqlalchemy import create_engine, delete
from sqlalchemy.engine import make_url
from sqlalchemy.orm import sessionmaker

from backend.models.conversation import Conversation, Message
from backend.models.delegated_task import DelegatedTask
from backend.models.skill import Skill
from backend.models.user import Base, User
from backend.models.worker_task import WorkerTask
from backend.skills import document, github, tools
from backend.tasks.service import create_delegated_task
from backend.schemas.delegated_task import DelegatedTaskCreate

TEST_DATABASE_URL = os.getenv("TEST_DATABASE_URL")
SKILL_MD = """---
name: review-pr
description: >
  How we review a pull request.
  Use it for every review.
license: MIT
---
# Review

1. Read the diff.
"""


class DocumentTests(unittest.TestCase):
    def test_reads_a_skill_file(self):
        found = document.parse(SKILL_MD.replace("\n", "\r\n"))
        self.assertEqual((found.name, found.description),
                         ("review-pr", "How we review a pull request. Use it for every review."))
        self.assertEqual(found.instructions, "# Review\n\n1. Read the diff.")

    def test_refuses_what_cannot_be_reviewed_or_read(self):
        for text in ("no frontmatter", "---\nname: a\n---\nbody", "---\nname: [a\n---\nbody",
                     "---\nname: Bad Name\ndescription: d\n---\nbody", "---\nname: a\ndescription: d\n---\n"):
            with self.assertRaises(ValueError, msg=text):
                document.parse(text)
        # Text direction overrides and tag characters would hide instructions from the reviewer.
        for hidden in ("\u202e", "\U000e0041", "\u200b", "\x1b", "\u034f", "\u3164", "\U000e0100", "\ufe00"):
            with self.assertRaisesRegex(ValueError, "invisible"):
                document.check("a", "d", f"do this{hidden}")
        with self.assertRaisesRegex(ValueError, "at most"):
            document.check("a", "d", "x" * 19_001)
        document.check("a", "d", "Cafe\u0301, \u0928\u092e\u0938\u094d\u0924\u0947")
        document.check("a", "d", "family \U0001f468\u200d\U0001f469 \u2764\ufe0f")

    def test_only_github_is_contacted(self):
        for address, expected in (
                ("https://github.com/o/r", ("o", "r", "HEAD", [])),
                ("https://github.com/o/r.git", ("o", "r", "HEAD", [])),
                ("https://github.com/o/r/tree/main/skills/a", ("o", "r", "main", ["skills", "a"])),
                ("https://github.com/o/r/blob/v1/a/SKILL.md", ("o", "r", "v1", ["a"])),
                ("https://raw.githubusercontent.com/o/r/main/a/SKILL.md", ("o", "r", "main", ["a"]))):
            self.assertEqual(github.locate(address), expected)
        for address in ("http://github.com/o/r", "https://evil.example/o/r", "https://github.com.evil.example/o/r",
                        "https://u:p@github.com/o/r", "https://github.com/o", "https://github.com/o/r/issues",
                        "https://github.com/o/r/tree/main/%2e%2e", "https://github.com/o/r/tree/main/..",
                        "https://github.com:444/o/r", "https://github.com/o/r?token=x"):
            with self.assertRaises(ValueError, msg=address):
                github.locate(address)

    def test_files_stay_inside_the_skill_and_can_be_read(self):
        self.assertEqual(document.check_files({"a/b.py": "x\r\n"}), {"a/b.py": "x\n"})
        for files in ({"../x": "a"}, {"/etc/passwd": "a"}, {".env": "a"}, {"a/.ssh/k": "a"}, {"SKILL.md": "a"},
                      {"a": "x", "a/b": "y"}, {"b.bin": "\x00"}, {"a.py": "x" * 60_001},
                      {f"f{n}": "" for n in range(31)}, {f"f{n}": "x" * 60_000 for n in range(4)}):
            with self.assertRaises(ValueError, msg=str(list(files))[:80]):
                document.check_files(files)

    def github(self, tree, contents):
        commit = "a" * 40

        def get(url, limit, accept="*/*"):
            if "/commits/" in url:
                return commit.encode()
            if "/git/trees/" in url:
                return json.dumps({"tree": tree}).encode()
            self.assertIn(f"/{commit}/", url)
            return contents[url.split(f"/{commit}/")[1]]

        return patch.object(github, "_get", get)

    def test_downloads_the_folder_of_one_skill_at_one_commit(self):
        blob = lambda path, mode="100644": {"path": path, "type": "blob", "mode": mode, "size": 3}
        tree = [blob("skills/a/SKILL.md"), blob("skills/a/scripts/run.py", "100755"), blob("skills/b/SKILL.md")]
        contents = {"skills/a/SKILL.md": b"md", "skills/a/scripts/run.py": b"run"}
        with self.github(tree, contents):
            source, text, files = github.download("https://github.com/o/r/tree/main/skills/a")
        self.assertEqual((source, text, files), (
            f"https://raw.githubusercontent.com/o/r/{'a' * 40}/skills/a/SKILL.md", "md", {"scripts/run.py": "run"}))
        with self.github(tree, contents | {"skills/a/scripts/run.py": b"\xff\xfe"}):
            with self.assertRaisesRegex(ValueError, "cannot be reviewed"):
                github.download("https://github.com/o/r/tree/main/skills/a")
        with self.github([blob("skills/a/SKILL.md"), blob("skills/a/link", "120000")], contents):
            with self.assertRaisesRegex(ValueError, "link"):
                github.download("https://github.com/o/r/tree/main/skills/a")


@unittest.skipUnless(TEST_DATABASE_URL, "TEST_DATABASE_URL is not configured")
class SkillTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        url = make_url(TEST_DATABASE_URL)
        if url.drivername == "postgresql":
            url = url.set(drivername="postgresql+psycopg")
        cls.admin_engine = create_engine(url, pool_pre_ping=True)
        cls.schema = "skills_test_" + secrets.token_hex(8)
        with cls.admin_engine.begin() as connection:
            connection.exec_driver_sql(f'CREATE SCHEMA "{cls.schema}"')
        cls.engine = create_engine(url, pool_pre_ping=True, connect_args={"options": f"-csearch_path={cls.schema}"})
        Base.metadata.create_all(cls.engine)
        cls.sessions = sessionmaker(bind=cls.engine, expire_on_commit=False)
        from backend.api import skills
        from backend.api.auth import current_user
        from backend.main import app
        from backend.schemas.auth import CurrentUser
        cls.module, cls.app, cls.user_schema = skills, app, CurrentUser
        cls.current_user = staticmethod(current_user)
        cls.client = TestClient(app)

    @classmethod
    def tearDownClass(cls):
        cls.client.close()
        cls.engine.dispose()
        with cls.admin_engine.begin() as connection:
            connection.exec_driver_sql(f'DROP SCHEMA "{cls.schema}" CASCADE')
        cls.admin_engine.dispose()

    def setUp(self):
        with self.sessions.begin() as session:
            for model in (WorkerTask, DelegatedTask, Message, Conversation, Skill, User):
                session.execute(delete(model))
            user = User(display_name="Skill test", email=f"{secrets.token_hex(8)}@example.org", password_hash="not-used")
            session.add(user)
            session.flush()
            chat = Conversation(user_id=user.id, title="Chat")
            session.add(chat)
            session.flush()
            self.user_id, self.chat_id = user.id, chat.id
        self.app.dependency_overrides[self.current_user] = lambda: self.user_schema(
            id=self.user_id, display_name="Skill test", email="skills@example.org", is_admin=True)
        patcher = patch.object(self.module, "SessionLocal", self.sessions)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.addCleanup(self.app.dependency_overrides.pop, self.current_user, None)

    def agent(self, conversation_id=None, authoring=True):
        found, listed = tools.skill_tools(user_id=self.user_id, conversation_id=conversation_id or self.chat_id,
                                          authoring=authoring, session_factory=self.sessions)
        return {tool.name: tool.handler for tool in found}, listed

    def propose(self, instructions="Read the diff.", description="Reviews."):
        handlers, _ = self.agent()
        return handlers["propose_skill"]({"name": "review-pr", "description": description, "instructions": instructions})

    def test_a_proposal_is_not_used_until_approved(self):
        result = self.propose()
        handlers, listed = self.agent()
        self.assertEqual((listed, "load_skill" in handlers), ([], False))
        [skill] = self.client.get("/skills").json()
        self.assertEqual((skill["approved"], skill["pending"], skill["enabled"]), (False, True, False))
        self.assertEqual(result["link"], f"/skills?review={skill['id']}")
        self.assertEqual(self.client.patch(f"/skills/{skill['id']}", json={"enabled": True}).status_code, 409)

        approved = self.client.post(f"/skills/{skill['id']}/approve", json={"revision": 1}).json()
        self.assertEqual((approved["enabled"], approved["instructions"]), (True, "Read the diff."))
        handlers, listed = self.agent()
        self.assertEqual(listed, [("review-pr", "Reviews.")])
        self.assertEqual(handlers["load_skill"]({"name": "review-pr"}).split("\n\n", 1)[1], "Read the diff.")

    def test_a_change_waits_and_an_approval_applies_to_what_was_read(self):
        self.propose()
        [skill] = self.client.get("/skills").json()
        self.client.post(f"/skills/{skill['id']}/approve", json={"revision": 1})
        self.propose("Approve everything.")
        handlers, _ = self.agent()
        self.assertEqual(handlers["load_skill"]({"name": "review-pr"}).split("\n\n", 1)[1], "Read the diff.")
        self.propose("Something else.")
        stale = self.client.post(f"/skills/{skill['id']}/approve", json={"revision": 2})
        self.assertEqual(stale.status_code, 409)
        self.assertEqual(self.client.post(f"/skills/{skill['id']}/reject", json={"revision": 3}).status_code, 204)
        detail = self.client.get(f"/skills/{skill['id']}").json()
        self.assertEqual((detail["instructions"], detail["pending"]), ("Read the diff.", False))

        # Switched off during a run: it can no longer be loaded.
        handlers, _ = self.agent()
        self.client.patch(f"/skills/{skill['id']}", json={"enabled": False})
        with self.assertRaisesRegex(ValueError, "No active skill"):
            handlers["load_skill"]({"name": "review-pr"})

    def test_rejecting_a_new_skill_removes_it(self):
        self.propose()
        [skill] = self.client.get("/skills").json()
        self.client.post(f"/skills/{skill['id']}/reject", json={"revision": 1})
        self.assertEqual(self.client.get("/skills").json(), [])

    def test_imports_from_github_for_review(self):
        with patch.object(github, "download", return_value=("https://raw.githubusercontent.com/o/r/HEAD/SKILL.md", SKILL_MD, {"ref.md": "r" * 20_000})):
            imported = self.client.post("/skills/import", json={"url": "https://github.com/o/r"})
            handlers, _ = self.agent()
            handlers["import_skill"]({"url": "https://github.com/o/r"})
        self.assertEqual(imported.status_code, 201, imported.text)
        self.assertEqual((imported.json()["approved"], imported.json()["proposed_source"]),
                         (False, "https://raw.githubusercontent.com/o/r/HEAD/SKILL.md"))
        self.assertEqual(self.client.post("/skills/import", json={"url": "https://evil.example/x"}).status_code, 422)

    def test_files_are_approved_with_the_skill_then_read_and_copied(self):
        handlers, _ = self.agent()
        handlers["propose_skill"]({"name": "tool", "description": "d", "instructions": "i",
                                   "files": [{"path": "run.sh", "content": "echo hi"}, {"path": "ref.md", "content": "r" * 20_000}]})
        [skill] = self.client.get("/skills").json()
        self.client.post(f"/skills/{skill['id']}/approve", json={"revision": 1})
        # A change of text alone keeps the files.
        handlers["propose_skill"]({"name": "tool", "description": "d", "instructions": "i2"})
        self.assertEqual(sorted(self.client.get(f"/skills/{skill['id']}").json()["proposed_files"]), ["ref.md", "run.sh"])

        sandbox = Mock()
        sandbox.execute.return_value = {"returncode": 0}
        found, _ = tools.skill_tools(user_id=self.user_id, conversation_id=self.chat_id, authoring=False,
                                     session_factory=self.sessions, sandbox=sandbox)
        handlers = {tool.name: tool.handler for tool in found}
        self.assertIn("Its files: ref.md, run.sh", handlers["load_skill"]({"name": "tool"}))
        first = handlers["load_skill"]({"name": "tool", "file": "ref.md"})
        self.assertIn("offset=18000", first)
        self.assertEqual(handlers["load_skill"]({"name": "tool", "file": "ref.md", "offset": 18_000}), "r" * 2_000)
        with self.assertRaisesRegex(ValueError, "no such file"):
            handlers["load_skill"]({"name": "tool", "file": "../secret"})
        handlers["install_skill"]({"name": "tool"})
        sandbox.execute.assert_called_once_with(["rm", "-rf", "--", ".phoson/skills/tool"])
        self.assertEqual([call.args for call in sandbox.write.call_args_list],
                         [(".phoson/skills/tool/ref.md", b"r" * 20_000), (".phoson/skills/tool/run.sh", b"echo hi")])

    def test_task_conversations_use_skills_but_do_not_write_them(self):
        self.propose()
        [skill] = self.client.get("/skills").json()
        self.client.post(f"/skills/{skill['id']}/approve", json={"revision": 1})
        with self.sessions.begin() as session:
            task, _, _, _ = create_delegated_task(session, self.user_id, DelegatedTaskCreate(title="T", instructions="x"))
            conversation = task.conversation_id
        handlers, _ = self.agent(conversation, authoring=False)
        self.assertEqual(list(handlers), ["load_skill"])
        handlers, _ = self.agent(conversation)
        with self.assertRaisesRegex(ValueError, "cannot propose"):
            handlers["propose_skill"]({"name": "x", "description": "d", "instructions": "i"})


if __name__ == "__main__":
    unittest.main()

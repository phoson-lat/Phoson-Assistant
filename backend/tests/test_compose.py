import unittest
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[2]


class SandboxIsolationTests(unittest.TestCase):
    """The agent's commands run in the sandbox, so it must not sit next to the other services."""

    def test_only_the_worker_shares_a_network_with_the_sandbox(self):
        for name in ("compose.yaml", "docker-compose.dev.yml"):
            with self.subTest(name):
                compose = yaml.safe_load((ROOT / name).read_text())
                networks = {service: set(spec.get("networks") or ["default"]) for service, spec in compose["services"].items()}
                neighbours = {service for service, joined in networks.items()
                              if service != "sandbox" and joined & networks["sandbox"]}
                self.assertEqual(neighbours, {"worker"})
                sandbox = compose["services"]["sandbox"]
                self.assertTrue(sandbox["read_only"])
                self.assertEqual(sandbox["cap_drop"], ["ALL"])


if __name__ == "__main__":
    unittest.main()

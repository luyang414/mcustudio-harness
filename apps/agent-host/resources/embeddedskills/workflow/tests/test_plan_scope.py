import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


WORKFLOW = Path(__file__).resolve().parents[1]
SCRIPT = WORKFLOW / "scripts" / "workflow.py"
SCOPE_WORDS = ("Keil", "CMake", "EIDE", "iar", "makefile")


def run_workflow(action: str, workspace: Path, *extra: str) -> tuple[int, dict]:
    process = subprocess.run(
        [sys.executable, "-B", str(SCRIPT), action, "--workspace", str(workspace), "--json", *extra],
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=60,
    )
    return process.returncode, json.loads(process.stdout)


class PlanScopeTests(unittest.TestCase):
    def assert_scope_only(self, payload: dict, action: str):
        details = payload["details"]
        self.assertTrue(all(not paths for paths in details["projects"].values()))
        steps = details["steps"] if action == "plan" else details["issues"]
        self.assertTrue(steps)
        requires = " ".join(steps[0]["suggestions"]) if action == "diagnose" else " ".join(steps[0]["requires"])
        for word in SCOPE_WORDS:
            self.assertIn(word, requires)
        self.assertIn("只覆盖", requires)
        if action == "plan":
            self.assertEqual(steps[0]["status"], "blocked")
            self.assertEqual(steps[0]["candidates"], {})
            self.assertEqual(steps[0]["commands"], [])

    def test_iar_only_workspace_does_not_claim_a_project_without_scope(self):
        with tempfile.TemporaryDirectory() as temp:
            workspace = Path(temp)
            (workspace / "blinky.ewp").write_text("<project></project>", encoding="utf-8")
            for action in ("plan", "diagnose"):
                with self.subTest(action=action):
                    code, payload = run_workflow(action, workspace)
                    self.assertEqual(code, 0)
                    self.assertEqual(payload["status"], "ok")
                    self.assert_scope_only(payload, action)

    def test_makefile_only_workspace_does_not_claim_a_project_without_scope(self):
        with tempfile.TemporaryDirectory() as temp:
            workspace = Path(temp)
            (workspace / "Makefile").write_text("all:\n\t@true\n", encoding="utf-8")
            for action in ("plan", "diagnose"):
                with self.subTest(action=action):
                    code, payload = run_workflow(action, workspace)
                    self.assertEqual(code, 0)
                    self.assertEqual(payload["status"], "ok")
                    self.assert_scope_only(payload, action)


if __name__ == "__main__":
    unittest.main()

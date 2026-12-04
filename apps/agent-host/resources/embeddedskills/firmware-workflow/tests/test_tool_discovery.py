import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch


WORKFLOW = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKFLOW / "scripts"))
import workflow  # noqa: E402


class ToolDiscoveryTest(unittest.TestCase):
    def test_keil_arm_root_maps_to_sibling_uv4(self):
        root = Path("C:/Users/demo/AppData/Local/Keil_v5/ARM")
        self.assertIn(
            root.parent / "UV4" / "UV4.exe",
            workflow.tool_discovery.uv4_path_candidates(str(root)),
        )

    def test_keil_explicit_executable_is_kept(self):
        executable = Path("D:/Tools/Keil_v5/UV4/UV4.exe")
        self.assertEqual(
            workflow.tool_discovery.uv4_path_candidates(str(executable)), [executable]
        )

    def test_iar_install_root_maps_to_iarbuild(self):
        root = Path("D:/Soft/iar/ewarm-9.60.3")
        self.assertIn(
            root / "common" / "bin" / "IarBuild.exe",
            workflow._iar_build_path_candidates(str(root)),
        )

    def test_registry_mdk_path_is_used_for_uv4(self):
        root = "D:/Tools/Keil_v5/ARM"

        def read(hive, key, name):
            if hive == "HKLM" and "Keil" in key and name == "Path":
                return root
            return ""

        with patch.object(workflow.tool_discovery, "registry_read", side_effect=read):
            with patch.object(workflow.tool_discovery, "windows_uninstall_entries", return_value=[]):
                with patch.dict(
                    os.environ,
                    {"MCU_UV4": "", "KEIL_ROOT": "", "KEIL_PATH": ""},
                    clear=False,
                ):
                    candidates = workflow.tool_discovery.uv4_install_candidates()
        self.assertIn(Path("D:/Tools/Keil_v5/UV4/UV4.exe"), candidates)

    def test_environment_root_is_used_for_gnu_tools(self):
        root = Path("D:/Tools/arm-gnu")
        with patch.object(workflow.tool_discovery, "windows_uninstall_entries", return_value=[]):
            with patch.dict(os.environ, {"MCU_GCC_ROOT": str(root)}, clear=False):
                candidates = workflow.known_tool_candidates("gcc")
        self.assertIn(root / "bin" / "arm-none-eabi-gcc.exe", candidates)

    def test_invalid_configured_tool_stops_without_fallback(self):
        with patch.object(workflow.shutil, "which", return_value=None):
            with patch.object(
                workflow.tool_discovery, "uv4_install_candidates", return_value=[Path(__file__)]
            ):
                self.assertIsNone(
                    workflow.tool_path({"uv4": "missing-UV4.exe"}, "uv4", ("UV4.exe",))
                )

    def test_remember_tool_preserves_project_config(self):
        with tempfile.TemporaryDirectory(prefix="workflow-tools-") as directory:
            workspace = Path(directory)
            existing = {
                "schemaVersion": 1,
                "hardware": {"part": "PY32F072C1BT7-E", "packageName": "LQFP48"},
                "project": {"name": "demo"},
            }
            (workspace / "mcustudio.json").write_text(
                json.dumps(existing), encoding="utf-8"
            )
            executable = workspace / "UV4.exe"
            executable.write_bytes(b"")

            details = workflow.remember_tool(workspace, "uv4", str(executable))

            self.assertEqual(details["path"], str(executable.resolve()))
            saved = json.loads(
                (workspace / "mcustudio.json").read_text(encoding="utf-8")
            )
            self.assertEqual(saved["hardware"], existing["hardware"])
            self.assertEqual(saved["project"], existing["project"])
            self.assertEqual(
                workflow.project_tool_paths(workspace),
                {"uv4": str(executable.resolve())},
            )

    def test_remember_tool_rejects_missing_executable(self):
        with tempfile.TemporaryDirectory(prefix="workflow-tools-") as directory:
            workspace = Path(directory)
            with self.assertRaisesRegex(ValueError, "工具路径不存在"):
                workflow.remember_tool(workspace, "uv4", str(workspace / "missing.exe"))


if __name__ == "__main__":
    unittest.main()

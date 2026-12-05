import contextlib
import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch


WORKFLOW = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKFLOW / "scripts"))
sys.path.insert(0, str(WORKFLOW.parent / "keil" / "scripts"))
import workflow  # noqa: E402
import keil_build  # noqa: E402


class ToolDiscoveryTest(unittest.TestCase):
    def test_diagnose_and_keil_use_the_same_uv4_resolution(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            tools = root / "tools.json"
            project_tools = root / "mcustudio.json"
            project = root / "demo.uvprojx"
            project.write_text(
                "<Project><Targets><Target><TargetName>Debug</TargetName>"
                "</Target></Targets></Project>", encoding="utf-8",
            )

            def executable(relative):
                path = root / relative
                path.parent.mkdir(parents=True, exist_ok=True)
                path.touch()
                path.chmod(0o755)
                return str(path)

            cli = executable("cli/UV4.exe")
            user = executable("user/UV4.exe")
            registered = executable("project/UV4.exe")
            on_path = executable("bin/UV4.exe")
            installed = executable("Keil_v5/UV4/UV4.exe")

            def run_uv4(argv, **kwargs):
                Path(argv[argv.index("-o") + 1]).write_text("Clean completed", encoding="utf-8")
                return subprocess.CompletedProcess(argv, 0, "", "")

            scenarios = [
                (cli, user, registered, on_path, installed, cli, "cli"),
                (None, user, registered, on_path, installed, user, "user:tools.uv4"),
                (None, None, registered, on_path, installed, registered, "project:tools.uv4"),
                (None, None, None, on_path, installed, on_path, "path:UV4.exe"),
                (None, None, None, None, installed, installed, "auto:install"),
                (None, None, None, None, None, None, None),
                ("missing-uv4.exe", user, registered, on_path, installed, None, "cli"),
                (None, False, registered, on_path, installed, None, "user:tools.uv4"),
                (None, None, "missing-uv4.exe", on_path, installed, None, "project:tools.uv4"),
            ]
            for override, user_value, project_value, path_value, known, expected, source in scenarios:
                with self.subTest(override=override, user=user_value, project=project_value,
                                  path=path_value, known=known):
                    user_paths = {"gcc": False}
                    if user_value is not None:
                        user_paths["uv4"] = user_value
                    tools.write_text(json.dumps({"tools": user_paths}), encoding="utf-8")
                    project_tools.write_text(json.dumps({
                        "tools": {"uv4": project_value} if project_value is not None else {},
                    }), encoding="utf-8")
                    shared = ["--workspace", str(root), "--tool-config", str(tools)]
                    if override is not None:
                        shared += ["--uv4", override]
                    env = {"MCU_UV4": "", "KEIL_ROOT": "", "KEIL_PATH": "",
                           "PATH": str(Path(path_value).parent) if path_value else str(root)}
                    diagnostic, build = io.StringIO(), io.StringIO()
                    with patch.dict(os.environ, env), \
                            patch.object(keil_build, "load_local_config", return_value={}), \
                            patch.object(workflow.tool_discovery, "uv4_install_candidates",
                                         return_value=[Path(known)] if known else []), \
                            patch.object(keil_build.subprocess, "run", side_effect=run_uv4) as native:
                        with contextlib.redirect_stdout(diagnostic):
                            self.assertEqual(workflow.main(["diagnose", *shared]), 0, diagnostic.getvalue())
                        with patch.object(sys, "argv", ["keil_build.py", "clean", "--project",
                                                        str(project), "--json", *shared]), contextlib.redirect_stdout(build):
                            try:
                                keil_build.main()
                            except SystemExit as exc:
                                self.assertEqual(exc.code, 1)
                    environment = json.loads(diagnostic.getvalue())["details"]["environment"]
                    receipt = json.loads(build.getvalue())
                    self.assertEqual(environment["native_tools"]["uv4"], expected)
                    self.assertEqual(environment["parameter_sources"].get("uv4"), source)
                    self.assertEqual(receipt["context"].get("parameter_sources", {}).get("uv4"), source)
                    self.assertIn("gcc", environment["tool_errors"])
                    if expected:
                        self.assertEqual(receipt["status"], "ok", receipt)
                        native.assert_called_once()
                        self.assertEqual(native.call_args.args[0][0], expected)
                        self.assertEqual(receipt["details"]["uv4"], expected)
                    else:
                        native.assert_not_called()
                        self.assertEqual(receipt["status"], "error")
                        if source:
                            self.assertEqual(environment["tool_errors"]["uv4"]["source"], source)
                            self.assertIn("uv4", receipt["error"]["message"].lower())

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

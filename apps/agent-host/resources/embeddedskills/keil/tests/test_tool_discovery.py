import os
import sys
import tempfile
import types
import unittest
from contextlib import nullcontext
from pathlib import Path
from unittest.mock import patch


KEIL = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(KEIL / "scripts"))
import tool_discovery  # noqa: E402


class Uv4DiscoveryTest(unittest.TestCase):
    def test_auto_detects_uv4_from_windows_uninstall_registration(self):
        with tempfile.TemporaryDirectory(prefix="keil-uninstall-") as directory:
            executable = Path(directory) / "UV4" / "UV4.exe"
            executable.parent.mkdir()
            executable.touch()
            uninstall = r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall"
            records = {uninstall: {}, uninstall + r"\MDK": {
                "DisplayName": "Keil MDK", "InstallLocation": directory,
            }}

            def open_key(hive, key):
                if hive == "machine" and key in records:
                    return nullcontext(key)
                raise OSError(key)

            def enum_key(key, index):
                if key == uninstall and index == 0:
                    return "MDK"
                raise OSError(key)

            def query(key, name):
                if name in records[key]:
                    return records[key][name], 1
                raise OSError(name)

            registry = types.SimpleNamespace(
                HKEY_LOCAL_MACHINE="machine", HKEY_CURRENT_USER="user",
                OpenKey=open_key, EnumKey=enum_key, QueryValueEx=query,
            )
            env = {"MCU_UV4": "", "KEIL_ROOT": "", "KEIL_PATH": "", "LOCALAPPDATA": directory}
            with patch.dict(sys.modules, {"winreg": registry}), patch.object(sys, "platform", "win32"), patch.dict(os.environ, env), patch.object(tool_discovery, "_UNINSTALL_CACHE", None):
                with patch("shutil.which", return_value=None):
                    self.assertEqual(tool_discovery.resolve_uv4(), str(executable.resolve()))

    def test_registry_mdk_path_maps_to_uv4(self):
        with tempfile.TemporaryDirectory(prefix="keil-discovery-") as directory:
            root = Path(directory) / "Keil_v5"
            executable = root / "UV4" / "UV4.exe"
            executable.parent.mkdir(parents=True)
            executable.write_bytes(b"")

            def read(hive, key, name):
                if hive == "HKLM" and "Keil" in key and name == "Path":
                    return str(root / "ARM")
                return ""

            with patch.object(tool_discovery, "registry_read", side_effect=read):
                with patch("shutil.which", return_value=None):
                    with patch.dict(
                        os.environ,
                        {"MCU_UV4": "", "KEIL_ROOT": "", "KEIL_PATH": ""},
                        clear=False,
                    ):
                        self.assertEqual(
                            tool_discovery.resolve_uv4(), str(executable.resolve())
                        )

    def test_project_tools_are_read_before_auto_detect(self):
        with tempfile.TemporaryDirectory(prefix="keil-discovery-") as directory:
            workspace = Path(directory)
            executable = workspace / "custom" / "UV4.exe"
            executable.parent.mkdir(parents=True)
            executable.write_bytes(b"")
            executable.chmod(0o755)
            (workspace / "mcustudio.json").write_text(
                '{"schemaVersion":1,"tools":{"uv4":"%s"}}'
                % str(executable).replace("\\", "\\\\"),
                encoding="utf-8",
            )
            paths = tool_discovery.load_tool_paths(tool_discovery.project_config_path(workspace))
            selection = tool_discovery.resolve_uv4_settings(None, {}, {}, paths)
            self.assertEqual(selection.path, str(executable.resolve()))
            self.assertEqual(selection.source, "project:tools.uv4")

    def test_environment_executable_wins_over_registry(self):
        with tempfile.TemporaryDirectory(prefix="keil-discovery-") as directory:
            executable = Path(directory) / "custom" / "UV4.exe"
            executable.parent.mkdir(parents=True)
            executable.write_bytes(b"")
            with patch.object(tool_discovery, "registry_read", return_value=""):
                with patch("shutil.which", return_value=None):
                    with patch.dict(os.environ, {"MCU_UV4": str(executable)}):
                        self.assertEqual(
                            tool_discovery.resolve_uv4(), str(executable.resolve())
                        )


if __name__ == "__main__":
    unittest.main()

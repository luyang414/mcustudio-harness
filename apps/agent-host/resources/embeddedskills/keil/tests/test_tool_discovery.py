import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch


KEIL = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(KEIL / "scripts"))
import keil_runtime  # noqa: E402


class Uv4DiscoveryTest(unittest.TestCase):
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

            with patch.object(keil_runtime, "_registry_read", side_effect=read):
                with patch.object(keil_runtime, "which", return_value=None):
                    with patch.dict(
                        os.environ,
                        {"MCU_UV4": "", "KEIL_ROOT": "", "KEIL_PATH": ""},
                        clear=False,
                    ):
                        self.assertEqual(
                            keil_runtime._auto_detect_uv4(), str(executable.resolve())
                        )

    def test_project_tools_are_read_before_auto_detect(self):
        with tempfile.TemporaryDirectory(prefix="keil-discovery-") as directory:
            workspace = Path(directory)
            executable = workspace / "custom" / "UV4.exe"
            executable.parent.mkdir(parents=True)
            executable.write_bytes(b"")
            (workspace / "mcustudio.json").write_text(
                '{"schemaVersion":1,"tools":{"uv4":"%s"}}'
                % str(executable).replace("\\", "\\\\"),
                encoding="utf-8",
            )
            with patch.object(keil_runtime, "_auto_detect_uv4", return_value=""):
                value, source = keil_runtime.resolve_param(
                    "uv4", None, workspace=str(workspace)
                )
            self.assertEqual(value, str(executable))
            self.assertEqual(source, "project:tools.uv4")

    def test_environment_executable_wins_over_registry(self):
        with tempfile.TemporaryDirectory(prefix="keil-discovery-") as directory:
            executable = Path(directory) / "custom" / "UV4.exe"
            executable.parent.mkdir(parents=True)
            executable.write_bytes(b"")
            with patch.object(keil_runtime, "_registry_read", return_value=""):
                with patch.object(keil_runtime, "which", return_value=None):
                    with patch.dict(os.environ, {"MCU_UV4": str(executable)}):
                        self.assertEqual(
                            keil_runtime._auto_detect_uv4(), str(executable.resolve())
                        )


if __name__ == "__main__":
    unittest.main()

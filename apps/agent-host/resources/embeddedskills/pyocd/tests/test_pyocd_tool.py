import contextlib
import hashlib
import io
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import pyocd_tool  # noqa: E402
from pyocd_tool import main  # noqa: E402


def invoke(*argv: str) -> tuple[int, str, str]:
    out, err = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        code = main(list(argv))
    return code, out.getvalue(), err.getvalue()


def completed(
    returncode: int, stdout: str = "", stderr: str = ""
) -> subprocess.CompletedProcess:
    return subprocess.CompletedProcess(["pyocd"], returncode, stdout, stderr)


class PyOcdToolTests(unittest.TestCase):
    def test_list_reports_probe_unique_id(self):
        output = "  #   Probe/Board     Unique ID   Target\n  0   ARM CMSIS-DAP   0700000032337779073932363836374d   ✖ stm32f103rb\n      NUCLEO-F103RB\n"
        with patch.object(
            pyocd_tool.subprocess, "run", return_value=completed(0, output)
        ):
            code, out, _ = invoke("list", "--json")
        payload = json.loads(out)
        self.assertEqual(code, 0)
        self.assertEqual(payload["status"], "ok")
        self.assertEqual(
            payload["details"]["probes"][0]["uniqueId"],
            "0700000032337779073932363836374d",
        )
        self.assertIn("1 个", payload["summary"])

    def test_list_without_probe_is_ok_and_explicit(self):
        with patch.object(
            pyocd_tool.subprocess,
            "run",
            return_value=completed(0, "No probes were found."),
        ):
            code, out, _ = invoke("list", "--json")
        payload = json.loads(out)
        self.assertEqual(code, 0)
        self.assertEqual(payload["details"]["probes"], [])
        self.assertIn("未检测到", payload["summary"])

    def test_flash_passes_pack_target_and_reports_programmed_bytes(self):
        with tempfile.TemporaryDirectory() as temp:
            image = Path(temp) / "app.hex"
            pack = Path(temp) / "device.pack"
            image.write_text(":00000001FF\n", encoding="utf-8")
            pack.write_text("pack", encoding="utf-8")
            output = "0001 I Erasing...\n0002 I programmed 3328 bytes (13 pages) at 13 kB/s\n"
            with patch.object(
                pyocd_tool.subprocess, "run", return_value=completed(0, output)
            ) as run:
                code, out, _ = invoke(
                    "flash",
                    "--file",
                    str(image),
                    "--pack",
                    str(pack),
                    "--target",
                    "PY32F072xB",
                    "--frequency",
                    "1000000",
                    "--json",
                )
        payload = json.loads(out)
        self.assertEqual(code, 0)
        self.assertEqual(payload["details"]["programmed"], 3328)
        self.assertIn("3328", payload["summary"])
        command = run.call_args.args[0]
        self.assertEqual(command[:3], [sys.executable, "-m", "pyocd"])
        self.assertIn("flash", command)
        self.assertIn("PY32F072xB", command)
        self.assertIn(str(pack), command)
        self.assertEqual(command[-1], str(image))

    def test_flash_discovers_pack_above_the_image_when_omitted(self):
        with tempfile.TemporaryDirectory() as temp:
            sdk = Path(temp) / "sdk"
            project = sdk / "Projects" / "demo"
            project.mkdir(parents=True)
            image = project / "app.hex"
            image.write_text(":00000001FF\n", encoding="utf-8")
            pack = sdk / "Packs" / "MDK" / "device.pack"
            pack.parent.mkdir(parents=True)
            pack.write_text("pack", encoding="utf-8")
            with patch.object(
                pyocd_tool.subprocess,
                "run",
                return_value=completed(0, "programmed 16 bytes"),
            ) as run:
                code, out, _ = invoke(
                    "flash", "--file", str(image), "--target", "PY32F072xB", "--json"
                )
            self.assertEqual(code, 0)
            self.assertIn("--pack", run.call_args.args[0])
            self.assertIn(str(pack), run.call_args.args[0])

    def test_flash_identical_image_is_reported_without_claiming_rewrite(self):
        with tempfile.TemporaryDirectory() as temp:
            image = Path(temp) / "app.hex"
            image.write_text(":00000001FF\n", encoding="utf-8")
            output = "identical 3328 bytes (13 pages) at 13 kB/s"
            with patch.object(
                pyocd_tool.subprocess, "run", return_value=completed(0, output)
            ):
                code, out, _ = invoke(
                    "flash", "--file", str(image), "--target", "PY32F072xB", "--json"
                )
        payload = json.loads(out)
        self.assertEqual(code, 0)
        self.assertEqual(payload["details"]["identical"], 3328)
        self.assertIn("未改写", payload["summary"])

    def test_flash_receipt_hashes_the_snapshot_dispatched_to_pyocd(self):
        with tempfile.TemporaryDirectory() as temp:
            image = Path(temp) / "app.hex"
            original = b":00000001FF\n"
            image.write_bytes(original)
            snapshots = []

            def fake_pyocd(command, **_kwargs):
                snapshot = Path(command[-1])
                snapshots.append(snapshot)
                image.write_bytes(b"replacement")
                self.assertNotEqual(snapshot, image)
                self.assertEqual(snapshot.read_bytes(), original)
                return completed(0, "identical 16 bytes")

            with patch.object(pyocd_tool.subprocess, "run", side_effect=fake_pyocd):
                code, out, _ = invoke(
                    "flash", "--file", str(image), "--target", "PY32F072xB",
                    "--probe", "probe-A", "--json",
                )
            self.assertEqual(code, 0)
            self.assertFalse(snapshots[0].exists())
            self.assertEqual(json.loads(out)["details"]["dispatchedHex"], {
                "path": str(image.resolve()), "sha256": hashlib.sha256(original).hexdigest(),
                "target": "PY32F072xB", "probe": "probe-A",
            })

    def test_flash_nonzero_exit_preserves_output_and_fails(self):
        with tempfile.TemporaryDirectory() as temp:
            image = Path(temp) / "app.hex"
            image.write_text("x", encoding="utf-8")
            with patch.object(
                pyocd_tool.subprocess,
                "run",
                return_value=completed(1, "", "Error: no probe was found"),
            ):
                code, out, _ = invoke(
                    "flash", "--file", str(image), "--target", "PY32F072xB", "--json"
                )
        payload = json.loads(out)
        self.assertEqual(code, 1)
        self.assertEqual(payload["error"]["code"], "nonzero_exit")
        self.assertIn("no probe", payload["error"]["message"])
        self.assertEqual(payload["details"]["returncode"], 1)

    def test_missing_arguments_fail_before_running_pyocd(self):
        cases = [
            (
                ("flash", "--target", "PY32F072xB", "--json"),
                "invalid_arguments",
            ),  # 缺 --file
            (
                ("flash", "--file", "missing.hex", "--target", "PY32F072xB", "--json"),
                "file_not_found",
            ),
            (
                ("flash", "--file", "x.hex", "--json"),
                "invalid_arguments",
            ),  # 缺 --target
            (("reset", "--json"), "invalid_arguments"),
        ]
        with patch.object(pyocd_tool.subprocess, "run") as run:
            for argv, expected in cases:
                with self.subTest(argv=argv):
                    code, out, _ = invoke(*argv)
                    payload = json.loads(out)
                    self.assertEqual(code, 1)
                    self.assertEqual(payload["error"]["code"], expected)
        run.assert_not_called()

    def test_missing_pack_is_reported(self):
        with tempfile.TemporaryDirectory() as temp:
            image = Path(temp) / "app.hex"
            image.write_text("x", encoding="utf-8")
            code, out, _ = invoke(
                "flash",
                "--file",
                str(image),
                "--target",
                "PY32F072xB",
                "--pack",
                str(Path(temp) / "missing.pack"),
                "--json",
            )
        payload = json.loads(out)
        self.assertEqual(code, 1)
        self.assertEqual(payload["error"]["code"], "pack_not_found")

    def test_pyocd_missing_and_timeout_are_explicit(self):
        with patch.object(
            pyocd_tool.subprocess, "run", side_effect=FileNotFoundError()
        ):
            code, out, _ = invoke("list", "--json")
        self.assertEqual(code, 1)
        self.assertEqual(json.loads(out)["error"]["code"], "pyocd_not_found")
        with patch.object(
            pyocd_tool.subprocess,
            "run",
            side_effect=subprocess.TimeoutExpired("pyocd", 1),
        ):
            code, out, _ = invoke("list", "--json")
        self.assertEqual(code, 1)
        self.assertEqual(json.loads(out)["error"]["code"], "timeout")

    def test_reset_and_mass_erase_build_expected_commands(self):
        with patch.object(
            pyocd_tool.subprocess, "run", return_value=completed(0, "done")
        ) as run:
            code, _, _ = invoke(
                "reset", "--target", "PY32F072xB", "--probe", "ID", "--json"
            )
            self.assertEqual(code, 0)
            reset_command = run.call_args.args[0]
            self.assertIn("reset", reset_command)
            self.assertIn("-u", reset_command)
            code, _, _ = invoke("erase", "--target", "PY32F072xB", "--mass", "--json")
            self.assertEqual(code, 0)
            erase_command = run.call_args.args[0]
            self.assertIn("erase", erase_command)
            self.assertIn("--mass", erase_command)

    def test_explicit_executable_is_used(self):
        with patch.object(
            pyocd_tool.subprocess, "run", return_value=completed(0, "done")
        ) as run:
            code, _, _ = invoke("list", "--exe", "C:/tools/pyocd.exe", "--json")
        self.assertEqual(code, 0)
        self.assertEqual(run.call_args.args[0][0], "C:/tools/pyocd.exe")


if __name__ == "__main__":
    unittest.main()

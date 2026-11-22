import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "idf_artifacts.py"


class IdfArtifactsTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory(prefix="esp idf ")
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name).resolve()
        self.build = self.root / "out debug"
        self.build.mkdir()
        for name in ("app.elf", "app.bin", "bootloader/bootloader.bin"):
            path = self.build / name
            path.parent.mkdir(exist_ok=True)
            path.write_bytes(name.encode())
        self.description = {
            "target": "esp32c3",
            "project_path": str(self.root),
            "build_dir": str(self.build),
            "app_elf": "app.elf",
            "app_bin": "app.bin",
        }
        self.manifest = {
            "flash_files": {"0x10000": "app.bin", "0x0": "bootloader/bootloader.bin"},
            "write_flash_args": ["--flash_mode", "dio"],
            "extra_esptool_args": {
                "chip": "esp32c3",
                "before": "default_reset",
                "after": "hard_reset",
                "stub": True,
            },
        }

    def inspect(self, target="esp32c3", raw_manifest=None):
        (self.build / "project_description.json").write_text(
            json.dumps(self.description), encoding="utf-8"
        )
        content = json.dumps(self.manifest) if raw_manifest is None else raw_manifest
        (self.build / "flasher_args.json").write_text(content, encoding="utf-8")
        return subprocess.run(
            [sys.executable, "-B", SCRIPT, "--project-dir", self.root,
             "--build-dir", self.build.name, "--target", target],
            capture_output=True,
            text=True,
        )

    def test_binds_selected_project_target_and_offset_image_bytes(self):
        result = self.inspect()
        self.assertEqual(result.returncode, 0, result.stderr)
        report = json.loads(result.stdout)
        self.assertEqual(report["target"], "esp32c3")
        self.assertEqual(report["app_elf"]["path"], str(self.build / "app.elf"))
        self.assertEqual([image["offset"] for image in report["flash_files"]], ["0x0", "0x10000"])
        self.assertEqual(report["flash_files"][1]["sha256"], hashlib.sha256(b"app.bin").hexdigest())
        self.assertEqual(report["extra_esptool_args"]["stub"], True)

    def test_rejects_stale_project_and_mismatched_target(self):
        result = self.inspect(target="esp32s3")
        self.assertEqual(result.returncode, 2)
        self.assertIn("target mismatch", result.stderr)
        self.description["project_path"] = str(self.root / "another project")
        result = self.inspect()
        self.assertEqual(result.returncode, 2)
        self.assertIn("project_path", result.stderr)

    def test_rejects_escaping_and_missing_files(self):
        self.manifest["flash_files"]["0x0"] = "../outside.bin"
        (self.root / "outside.bin").write_bytes(b"outside")
        result = self.inspect()
        self.assertEqual(result.returncode, 2)
        self.assertIn("outside the build directory", result.stderr)
        self.manifest["flash_files"]["0x0"] = "missing.bin"
        result = self.inspect()
        self.assertEqual(result.returncode, 2)
        self.assertIn("missing.bin", result.stderr)

    def test_rejects_overlapping_images_and_an_unmapped_app(self):
        images = self.manifest["flash_files"]
        images["0x1"] = images.pop("0x10000")
        result = self.inspect()
        self.assertEqual(result.returncode, 2)
        self.assertIn("overlapping flash images", result.stderr)
        images.pop("0x1")
        result = self.inspect()
        self.assertEqual(result.returncode, 2)
        self.assertIn("application binary is missing from flash_files", result.stderr)

    def test_rejects_duplicate_offsets_in_the_generated_json(self):
        raw_manifest = json.dumps(self.manifest).replace(
            '"0x0": "bootloader/bootloader.bin"',
            '"0x0": "app.bin", "0x0": "bootloader/bootloader.bin"',
        )
        result = self.inspect(raw_manifest=raw_manifest)
        self.assertEqual(result.returncode, 2)
        self.assertIn("duplicate JSON key", result.stderr)

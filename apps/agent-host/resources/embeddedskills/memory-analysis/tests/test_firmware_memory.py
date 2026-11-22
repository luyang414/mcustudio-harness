import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch


SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "firmware_memory.py"
sys.path.insert(0, str(SCRIPT.parent))
import firmware_memory


GNU_MAP = """\
Discarded input sections

 .debug_info    0x00000000 0x30 start.o

Memory Configuration

Name             Origin             Length             Attributes
FLASH            0x08000000         0x00000100         xr
RAM              0x20000000         0x00000040         xrw
*default*        0x00000000         0xffffffff

Linker script and memory map

.text           0x08000000 0x80
 .text.main     0x08000000 0x50 main.o
.data           0x20000000 0x10 load address 0x08000080
.bss_long_name
                0x20000010 0x20 load address 0x08000090
.overlap        0x20000014 0x08
.edge           0x20000038 0x10
.debug_info     0x00000000 0x50
Cross Reference Table
"""


class FirmwareMemoryTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(dir=Path(__file__).parent)
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.link_map = self.root / "before.map"
        self.link_map.write_text(GNU_MAP, encoding="utf-8")

    def invoke(self, *args):
        return subprocess.run([sys.executable, "-B", str(SCRIPT), *map(str, args)],
                              capture_output=True, text=True, check=False)

    def test_cli_map_and_comparison_distinguish_vma_lma_and_input_sections(self):
        result = self.invoke("map", self.link_map, "--threshold", 85)
        self.assertEqual(result.returncode, 0, result.stderr)
        report = json.loads(result.stdout)
        regions = {row["name"]: row for row in report["regions"]}
        self.assertEqual(regions["FLASH"]["coveredVmaBytes"], 128)
        self.assertEqual(regions["RAM"]["coveredVmaBytes"], 56)
        self.assertTrue(regions["RAM"]["atOrAboveThreshold"])
        self.assertEqual(report["sections"][1]["explicitLma"], 0x08000080)
        self.assertEqual([row["name"] for row in report["sectionsOutsideOrCrossingRegions"]], [".edge"])
        self.assertEqual(len(report["sections"]), 6)

        after = self.root / "after.map"
        after.write_text(GNU_MAP.replace("0x08000000 0x80", "0x08000000 0x90"), encoding="utf-8")
        comparison = self.invoke("compare", self.link_map, after)
        self.assertEqual(comparison.returncode, 0, comparison.stderr)
        self.assertEqual(json.loads(comparison.stdout)["sectionSizeChanges"],
                         [{"name": ".text", "beforeBytes": 128, "afterBytes": 144, "deltaBytes": 16}])

    def test_scan_and_invalid_map(self):
        (self.root / "failed.map").write_text("unsupported format", encoding="utf-8")
        report = self.invoke("scan", self.root)
        self.assertEqual(report.returncode, 0, report.stderr)
        self.assertEqual(json.loads(report.stdout)["candidates"], ["before.map", "failed.map"])
        invalid = self.invoke("map", self.root / "failed.map")
        self.assertEqual(invalid.returncode, 1)
        self.assertIn("expected a GNU ld linker map", invalid.stderr)

    def test_elf_tool_protocol_file_backing_and_symbol_order(self):
        image = self.root / "firmware with spaces.elf"
        image.write_bytes(b"\x7fELF")
        section_stdout = "[ 2] .bss NOBITS 20000010"
        program_stdout = (
            "LOAD 0x1000 0x08000000 0x08000000 0x80 0x80 R E 0x1000\n"
            "LOAD 0x2000 0x20000000 0x08000080 0x10 0x30 RW 0x1000\n"
        )
        nm_stdout = "08000010 00000008 T small\n20000010 00000020 B largest buffer\n"
        results = [subprocess.CompletedProcess([], 0, output, "")
                   for output in (section_stdout, program_stdout, nm_stdout)]
        with patch.object(firmware_memory.subprocess, "run", side_effect=results) as run:
            report = firmware_memory.analyze_elf(image, "readelf", "nm", 1)
        segment = report["loadSegments"][1]
        self.assertEqual((segment["fileBytes"], segment["memoryBytes"]), (16, 48))
        self.assertEqual(report["topSymbols"][0]["name"], "largest buffer")
        self.assertEqual(run.call_args_list[0].args[0], ["readelf", "-W", "-S", str(image)])
        self.assertIn("--defined-only", run.call_args_list[2].args[0])


if __name__ == "__main__":
    unittest.main()

import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch


WORKFLOW = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKFLOW / "scripts"))
import workflow  # noqa: E402


PROJECT_XML = """<?xml version="1.0" encoding="UTF-8"?>
<Project>
  <Targets>
    <Target>
      <TargetName>Project</TargetName>
      <TargetOption>
        <TargetCommonOption>
          <Device>PY32F072xB</Device>
        </TargetCommonOption>
      </TargetOption>
    </Target>
  </Targets>
</Project>
"""


def project_tree(root: Path, *, keil: bool = True, makefile: bool = True) -> Path:
    project = (
        root
        / "Projects"
        / "PY32F072-STK"
        / "Example"
        / "USART"
        / "USART_HyperTerminal_IT"
    )
    project.mkdir(parents=True)
    if keil:
        (project / "MDK-ARM").mkdir()
        (project / "MDK-ARM" / "Project.uvprojx").write_text(
            PROJECT_XML, encoding="utf-8"
        )
    if makefile:
        (project / "EIDE").mkdir()
        (project / "EIDE" / "Makefile").write_text("all:\n\t@true\n", encoding="utf-8")
    packs = root / "Packs" / "MDK"
    packs.mkdir(parents=True)
    (packs / "Puya.PY32F0xx_DFP.1.2.7.pack").write_bytes(b"pack")
    return project


def fake_tools(**overrides):
    paths = {
        "uv4": "C:/tools/UV4.exe",
        "iarbuild": None,
        "cmake": "C:/tools/cmake.exe",
        "make": "C:/tools/make.exe",
        "gcc": "C:/tools/arm-none-eabi-gcc.exe",
        "unify_builder": None,
        "pyocd": None,
        "openocd": None,
        "jlink": None,
        "jlink_gdb": None,
        "probe_rs": None,
        "gdb": "C:/tools/arm-none-eabi-gdb.exe",
    }
    paths.update(overrides)
    return paths


def fake_modules(*available):
    def find_spec(name):
        return object() if name in available else None

    return find_spec


class RecommendTests(unittest.TestCase):
    def test_recommends_keil_pyocd_serial_for_cmsis_dap(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            project = project_tree(root)
            projects = {
                "gcc": [],
                "keil": [project / "MDK-ARM" / "Project.uvprojx"],
                "eide": [],
            }
            hardware = {
                "probes": [
                    {
                        "id": "0700000032337779073932363836374d",
                        "board": "ARM CMSIS-DAP",
                        "target": "stm32f103rb",
                    }
                ],
                "serial_ports": [
                    {
                        "port": "COM10",
                        "description": "USB-SERIAL CH340",
                        "chip": "ch340",
                    },
                    {"port": "COM7", "description": "USB 串行设备", "chip": ""},
                ],
            }
            with patch.object(
                workflow,
                "tool_path",
                side_effect=lambda tools, key, names: fake_tools()[key],
            ):
                with patch.object(
                    workflow.importlib.util,
                    "find_spec",
                    side_effect=fake_modules("pyocd", "serial"),
                ):
                    result = workflow.recommend_combination(
                        projects, {}, {}, hardware, project
                    )
            self.assertEqual(result["build"]["backend"], "keil")
            self.assertEqual(result["build"]["status"], "ready")
            self.assertEqual(result["flash"]["backend"], "pyocd")
            self.assertEqual(result["flash"]["status"], "ready")
            self.assertEqual(result["flash"]["target"], "PY32F072xB")
            self.assertEqual(result["observe"]["backend"], "serial")
            self.assertEqual(result["observe"]["status"], "ready")
            self.assertEqual(result["observe"]["port"], "COM10")

    def test_missing_probe_blocks_pyocd_but_keeps_build_recommendation(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            project = project_tree(root)
            projects = {
                "gcc": [],
                "keil": [project / "MDK-ARM" / "Project.uvprojx"],
                "eide": [],
            }
            hardware = {"probes": [], "serial_ports": []}
            with patch.object(
                workflow,
                "tool_path",
                side_effect=lambda tools, key, names: fake_tools()[key],
            ):
                with patch.object(
                    workflow.importlib.util,
                    "find_spec",
                    side_effect=fake_modules("pyocd", "serial"),
                ):
                    result = workflow.recommend_combination(
                        projects, {}, {}, hardware, project
                    )
            self.assertEqual(result["build"]["backend"], "keil")
            self.assertEqual(result["flash"]["backend"], "pyocd")
            self.assertEqual(result["flash"]["status"], "blocked")
            self.assertEqual(result["observe"]["status"], "blocked")
            self.assertTrue(
                any(
                    item.get("missing") == "CMSIS-DAP 探针"
                    for item in result["upgrade"]
                )
            )

    def test_without_keil_recommends_makefile_when_make_and_gcc_exist(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            project_tree(root, keil=False, makefile=True)
            projects = {"gcc": [], "keil": [], "eide": []}
            hardware = {"probes": [], "serial_ports": []}
            with patch.object(
                workflow,
                "tool_path",
                side_effect=lambda tools, key, names: fake_tools(uv4=None)[key],
            ):
                with patch.object(
                    workflow.importlib.util,
                    "find_spec",
                    side_effect=fake_modules("pyocd", "serial"),
                ):
                    result = workflow.recommend_combination(
                        projects, {}, {}, hardware, root
                    )
            self.assertEqual(result["build"]["backend"], "makefile")
            self.assertEqual(result["build"]["status"], "ready")

    def test_keil_only_offers_manual_debug_alternative(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            project = project_tree(root)
            projects = {
                "gcc": [],
                "keil": [project / "MDK-ARM" / "Project.uvprojx"],
                "eide": [],
            }
            hardware = {"probes": [], "serial_ports": []}
            with patch.object(
                workflow,
                "tool_path",
                side_effect=lambda tools, key, names: fake_tools(
                    gcc=None, make=None, gdb=None
                )[key],
            ):
                with patch.object(
                    workflow.importlib.util, "find_spec", side_effect=fake_modules()
                ):
                    result = workflow.recommend_combination(
                        projects, {}, {}, hardware, project
                    )
            self.assertEqual(result["build"]["backend"], "keil")
            self.assertTrue(
                any(item.get("debug") == "keil-gui" for item in result["alternatives"])
            )

    def test_multiple_unidentifiable_serial_ports_require_explicit_selection(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            project = project_tree(root)
            projects = {
                "gcc": [],
                "keil": [project / "MDK-ARM" / "Project.uvprojx"],
                "eide": [],
            }
            hardware = {
                "probes": [],
                "serial_ports": [
                    {"port": "COM3", "description": "Generic", "chip": ""},
                    {"port": "COM4", "description": "Generic", "chip": ""},
                ],
            }
            with patch.object(
                workflow,
                "tool_path",
                side_effect=lambda tools, key, names: fake_tools()[key],
            ):
                with patch.object(
                    workflow.importlib.util,
                    "find_spec",
                    side_effect=fake_modules("serial"),
                ):
                    result = workflow.recommend_combination(
                        projects, {}, {}, hardware, project
                    )
            self.assertEqual(result["observe"]["status"], "blocked")
            self.assertIsNone(result["observe"]["port"])

    def test_pyocd_probe_parser_accepts_real_list_output(self):
        output = (
            "  #   Probe/Board     Unique ID                                          Target\n"
            "----------------------------------------------------------------------------------------\n"
            "  0   ARM CMSIS-DAP   0700000032337779073932363836374da5a5a5a597969908   ✖︎ stm32f103rb\n"
            "      NUCLEO-F103RB\n"
        )
        probes = workflow.parse_pyocd_probes(output)
        self.assertEqual(
            probes,
            [
                {
                    "id": "0700000032337779073932363836374da5a5a5a597969908",
                    "board": "ARM CMSIS-DAP",
                    "target": "✖︎ stm32f103rb",
                }
            ],
        )
        self.assertIn("pyocd", workflow.PROBE_BACKENDS)

    def test_legacy_eide_json_returns_upgrade_hint(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            project = root / "legacy"
            (project / ".eide").mkdir(parents=True)
            (project / ".eide" / "eide.json").write_text("{}", encoding="utf-8")
            hints = workflow.legacy_eide_hints(root)
            self.assertEqual(len(hints), 1)
            self.assertEqual(hints[0]["code"], "eide_legacy_json")
            self.assertEqual(hints[0]["paths"], [str(project)])
            self.assertIn("VS Code", hints[0]["message"])
            (project / ".eide" / "eide.yml").write_text(
                "name: legacy\n", encoding="utf-8"
            )
            self.assertEqual(workflow.legacy_eide_hints(root), [])


if __name__ == "__main__":
    unittest.main()

import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from xml.sax.saxutils import escape


SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "check_peripheral.py"


class CheckPeripheralTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.project = "MDK-ARM/demo.uvprojx"
        self.source = "Core/SRC/usart.c"
        self.header = "Core/INC/usart.h"
        self.main = "Core/SRC/main.c"
        self.driver = "Drivers/Src/sdk_uart.c"
        self.startup = "MDK-ARM/startup_demo.s"
        self.write(self.startup, "__Vectors DCD __initial_sp, Reset_Handler\n"
                   "    DCD 0, TIM1_IRQHandler, TIM1_CC_IRQHandler ; shared vector\n"
                   "__Vectors_End\n")
        self.config = "Core/INC/sdk_hal_conf.h"
        self.write(self.source, "void Studio_USART1_Init(void)\n{\n}\n")
        self.write(self.header, "#ifndef USART_H\n#define USART_H\nvoid Studio_USART1_Init(void);\n#endif\n")
        self.write(self.main, '#include "usart.h"\nint main(void) {\n    Studio_USART1_Init();\n}\n')
        self.write(self.driver, "/* SDK driver */\n")
        self.write(self.config, "#ifndef CONF_H\n#define CONF_H\n#define HAL_UART_MODULE_ENABLED\n#endif\n")
        self.write_project([self.main, self.source, self.driver])

    def write(self, relative, contents):
        path = self.root / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(contents, encoding="utf-8")

    def files(self, paths, excluded=()):
        files = []
        for path in paths:
            mdk_path = "..\\" + path.replace("/", "\\")
            option = "<FileOption><CommonProperty><IncludeInBuild>0</IncludeInBuild></CommonProperty></FileOption>" if path in excluded else ""
            file_type = 2 if path.endswith(".s") else 1
            files.append(f"<File><FileName>{escape(Path(path).name)}</FileName><FileType>{file_type}</FileType><FilePath>{escape(mdk_path)}</FilePath>{option}</File>")
        return "<Files>" + "".join(files) + "</Files>"

    def write_project(self, paths, excluded=(), excluded_group=(), release_extra=()):
        group = "<Group>" + self.files([*paths, self.startup], excluded) + "</Group>"
        if excluded_group:
            group += (
                "<Group><GroupOption><CommonProperty><IncludeInBuild>0</IncludeInBuild>"
                "</CommonProperty></GroupOption>" + self.files(excluded_group) + "</Group>"
            )
        other = "<Group>" + self.files([self.main, self.source, self.driver, self.startup, *release_extra]) + "</Group>"
        self.write(self.project, (
            "<Project><Targets><Target><TargetName>Debug</TargetName><Groups>"
            + group + "</Groups></Target><Target><TargetName>Release</TargetName><Groups>"
            + other + "</Groups></Target></Targets></Project>"
        ))

    def check(self, *extra, target="Debug", module=True):
        command = [
            sys.executable, "-B", str(SCRIPT), "--workspace", str(self.root),
            "--project", self.project, "--target", target,
        ]
        if module:
            command.extend(["--module", "usart:Studio_USART1_Init"])
        result = subprocess.run([*command, *extra], capture_output=True, encoding="utf-8")
        self.assertTrue(result.stdout, result.stderr)
        return result.returncode, json.loads(result.stdout)

    def rules(self, result):
        return {(item["severity"], item["rule"]) for item in result["details"]["diagnostics"]}

    def test_clean_module_and_driver_are_read_only(self):
        def hashes():
            return {path: hashlib.sha256(path.read_bytes()).hexdigest()
                    for path in self.root.rglob("*") if path.is_file()}
        before = hashes()
        code, result = self.check("--hal-config", self.config, "--hal-module",
                                  "HAL_UART_MODULE_ENABLED", "--driver", self.driver)
        self.assertEqual(code, 0)
        self.assertEqual(result["status"], "ok")
        self.assertEqual(result["details"]["diagnostics"], [])
        self.assertEqual(hashes(), before)

    def test_missing_declaration_and_selected_target_registration(self):
        self.write(self.header, "/* void Studio_USART1_Init(void); */\n")
        self.write_project([self.main, self.driver])
        code, result = self.check()
        self.assertEqual(code, 1)
        self.assertIn(("error", "missing-init-declaration"), self.rules(result))
        self.assertIn(("error", "missing-registration"), self.rules(result))

    def test_disabled_source_and_duplicate_registration(self):
        self.write_project([self.main, self.source, self.source], excluded=(self.source,),
                           excluded_group=(self.driver,))
        code, result = self.check("--driver", self.driver)
        self.assertEqual(code, 1)
        self.assertIn(("error", "duplicate-registration"), self.rules(result))
        excluded = {item["path"] for item in result["details"]["diagnostics"] if item["rule"] == "excluded-from-build"}
        self.assertEqual(excluded, {self.source, self.driver})

    def test_template_markers_duplicates_and_missing_hal_module(self):
        self.write(self.source, "void Studio_USART1_Init(void) {}\nvoid TIM1_IRQHandler(void) {}\n")
        extra = "Core/SRC/py32_it.c"
        self.write(extra, "void TIM1_IRQHandler(void) {}\nint value = {{value}};\n")
        self.write(self.config, "// #define HAL_UART_MODULE_ENABLED\n")
        self.write_project([self.main, self.source, self.driver, extra])
        code, result = self.check("--changed", extra, "--hal-config", self.config,
                                  "--hal-module", "HAL_UART_MODULE_ENABLED")
        self.assertEqual(code, 1)
        self.assertTrue({("error", "duplicate-irq"), ("error", "template-placeholder"),
                         ("error", "missing-hal-module")} <= self.rules(result))
        placeholder = next(item for item in result["details"]["diagnostics"] if item["rule"] == "template-placeholder")
        self.assertEqual((placeholder["path"], placeholder["line"]), (extra, 2))

    def test_conditional_matches_require_review_and_comments_pass(self):
        self.write(self.main, '#include "usart.h" /* USER CODE */\nint main(void) {\n'
                   '#if TARGET_ENABLED\n    Studio_USART1_Init();\n#endif\n}\n')
        self.write(self.source, "void Studio_USART1_Init(void) {}\nvoid TIM1_IRQHandler(void) {}\n"
                   "/* void TIM1_IRQHandler(void) {} */\n")
        extra = "Core/SRC/py32_it.c"
        self.write(extra, "#ifdef ALTERNATE\nvoid TIM1_IRQHandler(void) {}\n#endif\n")
        self.write_project([self.main, self.source, self.driver, extra])
        code, result = self.check("--changed", extra)
        self.assertEqual(code, 0)
        self.assertEqual(result["status"], "needs_review")
        self.assertTrue({("warning", "conditional-init-call"), ("warning", "conditional-irq")} <= self.rules(result))

    def test_unrelated_conditional_does_not_hide_missing_init_and_known_duplicates(self):
        self.write(self.main, '#include "usart.h"\n#if OTHER\nint unrelated;\n#endif\n'
                   'int main(void) {\n    /* Studio_USART1_Init(); */\n}\n')
        self.write(self.source, "void Studio_USART1_Init(void) {}\nvoid TIM1_IRQHandler(void) {}\n")
        extra = "Core/SRC/py32_it.c"
        self.write(extra, "void TIM1_IRQHandler(void) {}\n#if OTHER\nvoid TIM1_IRQHandler(void) {}\n#endif\n")
        self.write_project([self.main, self.source, extra])
        code, result = self.check("--changed", extra)
        self.assertEqual(code, 1)
        self.assertTrue({("error", "missing-init-call"), ("error", "duplicate-irq")} <= self.rules(result))

    def test_hal_macro_undefined_after_definition(self):
        self.write(self.config, "#define HAL_UART_MODULE_ENABLED\n#undef HAL_UART_MODULE_ENABLED\n")
        code, result = self.check("--hal-config", self.config, "--hal-module", "HAL_UART_MODULE_ENABLED")
        self.assertEqual(code, 1)
        self.assertIn(("error", "missing-hal-module"), self.rules(result))

    def test_conditional_hal_undef_and_macro_irq_require_review(self):
        self.write(self.config, "#define HAL_UART_MODULE_ENABLED\n#if UNSUPPORTED\n"
                   "#undef HAL_UART_MODULE_ENABLED\n#endif\n")
        self.write(self.source, "void Studio_USART1_Init(void) {}\n"
                   "#define HANDLER(name) void name ## _IRQHandler(void)\nHANDLER(TIM1) {}\n")
        code, result = self.check("--hal-config", self.config, "--hal-module", "HAL_UART_MODULE_ENABLED")
        self.assertEqual(code, 0)
        self.assertEqual(result["status"], "needs_review")
        self.assertEqual(self.rules(result), {("warning", "conditional-hal-module"),
                                              ("warning", "macro-irq")})

    def test_unknown_target_and_paths_outside_project_fail(self):
        code, result = self.check(target="Unknown")
        self.assertEqual(code, 2)
        self.assertIn(("error", "invalid-input"), self.rules(result))
        code, result = self.check("--changed", "../other.c")
        self.assertEqual(code, 2)
        self.assertIn(("error", "invalid-input"), self.rules(result))

    def test_declarations_and_strings_do_not_count_as_main_integration(self):
        self.write(self.main, 'const char *message = "#include \\"usart.h\\"";\n'
                   'void Studio_USART1_Init(void);\nint main(void) { return 0; }\n')
        code, result = self.check()
        self.assertEqual(code, 1)
        self.assertTrue({("error", "missing-module-include"), ("error", "missing-init-call")} <= self.rules(result))

    def test_duplicate_calls_and_includes_are_rejected(self):
        self.write(self.main, '#include "usart.h"\n#include "usart.h"\n'
                   'int main(void) { Studio_USART1_Init(); Studio_USART1_Init(); }\n')
        code, result = self.check("--module", "usart:Studio_USART1_Init")
        self.assertEqual(code, 1)
        self.assertEqual(self.rules(result), {("error", "duplicate-module-include"),
                                              ("error", "duplicate-init-call")})


    def configure_dma_timer(self, *, handler="TIM1_CC_IRQHandler", enable="HAL_NVIC_EnableIRQ(TIM1_CC_IRQn);",
                            init_order="Studio_DMA_Init(); Studio_TIM1_Init();"):
        self.write(self.main, '#include "usart.h"\nint main(void) {\n'
                   '    Studio_USART1_Init();\n    ' + init_order + '\n}\n')
        timer = "Core/SRC/tim.c"
        irq = "Core/SRC/chip_it.c"
        dma = "Core/SRC/dma.c"
        self.write(timer, "void Studio_TIM1_Init(void) { HAL_TIM_Init(&htim1); }\n"
                   "void Studio_TIM6_Init(void) {}\n"
                   "void HAL_TIM_Base_MspInit(TIM_HandleTypeDef *htim) {\n"
                   "    if (htim->Instance == TIM1) {\n"
                   "        HAL_DMA_Init(&hdma);\n        " + enable + "\n    }\n}\n")
        self.write(irq, f"void {handler}(void) {{}}\n")
        self.write(dma, "void Studio_DMA_Init(void) { __HAL_RCC_DMA_CLK_ENABLE(); }\n")
        self.write_project([self.main, self.source, self.driver, timer, irq, dma])

    def test_dma_timer_and_direct_irq_enable_are_paired(self):
        self.configure_dma_timer(init_order="Studio_TIM6_Init(); Studio_DMA_Init(); Studio_TIM1_Init();")
        code, result = self.check()
        self.assertEqual(code, 0)
        self.assertEqual(result["status"], "ok")

    def test_handler_typo_checks_selected_vector_table_not_exports(self):
        self.configure_dma_timer(handler="TIM1_TYPO_IRQHandler")
        startup = self.root / self.startup
        startup.write_text(startup.read_text(encoding="utf-8")
                           + "    EXPORT TIM1_TYPO_IRQHandler [WEAK]\n"
                           + "    DCD TIM1_TYPO_IRQHandler\n", encoding="utf-8")
        code, result = self.check()
        self.assertEqual(code, 1)
        self.assertEqual(self.rules(result), {("error", "irq-not-in-vector-table"),
                                              ("warning", "missing-irq-handler")})

    def test_handler_without_enable_and_conditional_enable_warn(self):
        for enable, rule in (("/* HAL_NVIC_EnableIRQ(TIM1_CC_IRQn); */", "missing-irq-enable"),
                             ("#if FEATURE\n        NVIC_EnableIRQ(TIM1_CC_IRQn);\n#endif", "conditional-irq-pair")):
            with self.subTest(rule=rule):
                self.configure_dma_timer(enable=enable)
                code, result = self.check()
                self.assertEqual(code, 0)
                self.assertEqual(result["status"], "needs_review")
                self.assertEqual(self.rules(result), {("warning", rule)})

    def test_dma_init_after_dependent_timer_on_same_line_or_missing(self):
        for order in ("Studio_TIM1_Init(); Studio_DMA_Init();", "Studio_TIM1_Init();",
                      "if (enabled) { Studio_DMA_Init(); } Studio_TIM1_Init();"):
            with self.subTest(order=order):
                self.configure_dma_timer(init_order=order)
                code, result = self.check()
                self.assertEqual(code, 0)
                self.assertEqual(self.rules(result), {("warning", "dma-init-order")})

    def test_callback_not_registered_without_changed_argument(self):
        callback = "Core/SRC/app_tim.c"
        self.write(callback, "void HAL_TIM_PeriodElapsedCallback(void *timer) {}\n")
        self.write_project([self.main, self.source, self.driver],
                           release_extra=[callback])
        code, result = self.check(module=False)
        self.assertEqual(code, 0)
        self.assertEqual(result["status"], "needs_review")
        self.assertEqual(self.rules(result), {("warning", "unregistered-core-source")})
        self.assertEqual(result["details"]["diagnostics"][0]["path"], callback)
        code, result = self.check(target="Release", module=False)
        self.assertEqual(code, 0)
        self.assertEqual(result["status"], "ok")

    def test_callback_excluded_from_build_without_changed_argument(self):
        callback = "Core/SRC/app_tim.c"
        self.write(callback, "void HAL_TIM_PeriodElapsedCallback(void *timer) {}\n")
        self.write_project([self.main, self.source, self.driver, callback], excluded=(callback,))
        code, result = self.check(module=False)
        self.assertEqual(code, 0)
        self.assertEqual(result["status"], "needs_review")
        self.assertEqual(self.rules(result), {("warning", "excluded-core-source")})
        self.assertEqual(result["details"]["diagnostics"][0]["path"], callback)
        code, result = self.check("--changed", callback, module=False)
        self.assertEqual(code, 1)
        self.assertEqual(self.rules(result), {("error", "excluded-from-build")})

    def configure_ll_dma_timer(self, body, init_order):
        timer = "Core/SRC/tim.c"
        dma = "Core/SRC/dma.c"
        self.write(self.main, '#include "usart.h"\nint main(void) {\n'
                   '    Studio_USART1_Init();\n    ' + init_order + '\n}\n')
        self.write(timer, "void Studio_TIM14_Init(void)\n{\n" + body + "}\n")
        self.write(dma, "void Studio_DMA_Init(void) { LL_AHB1_GRP1_EnableClock(LL_AHB1_GRP1_PERIPH_DMA1); }\n")
        self.write_project([self.main, self.source, self.driver, timer, dma])

    def test_ll_dma_configuration_requires_earlier_shared_dma_init(self):
        config = ("    LL_SYSCFG_SetDMARemap(DMA1, LL_DMA_CHANNEL_1, LL_SYSCFG_DMA_MAP_TIM14_CH1);\n"
                  "    LL_DMA_ConfigTransfer(DMA1, LL_DMA_CHANNEL_1, LL_DMA_DIRECTION_MEMORY_TO_PERIPH);\n")
        clock = "    LL_AHB1_GRP1_EnableClock(LL_AHB1_GRP1_PERIPH_DMA1);\n"
        cases = (
            ("late shared init", config, "Studio_TIM14_Init(); Studio_DMA_Init();", {("warning", "dma-init-order")}),
            ("local clock after setup", config + clock, "Studio_TIM14_Init(); Studio_DMA_Init();",
             {("warning", "dma-init-order")}),
            ("shared init first", config, "Studio_DMA_Init(); Studio_TIM14_Init();", set()),
            ("local clock before setup", clock + config, "Studio_TIM14_Init();", set()),
        )
        for name, body, order, expected in cases:
            with self.subTest(name):
                self.configure_ll_dma_timer(body, order)
                code, result = self.check()
                self.assertEqual(code, 0)
                self.assertEqual(self.rules(result), expected)

    def test_disabled_startup_yields_review_instead_of_wrong_vector_error(self):
        self.configure_dma_timer()
        project = self.root / self.project
        xml = project.read_text(encoding="utf-8")
        xml = xml.replace(r"\startup_demo.s</FilePath>", r"\startup_demo.s</FilePath>"
                          "<FileOption><CommonProperty><IncludeInBuild>0</IncludeInBuild></CommonProperty></FileOption>", 1)
        project.write_text(xml, encoding="utf-8")
        code, result = self.check()
        self.assertEqual(code, 0)
        self.assertEqual(self.rules(result), {("warning", "startup-vectors-unverified")})

    def configure_ide(self):
        self.write_project([self.main, self.source, self.driver])
        project = self.root / self.project
        xml = project.read_text(encoding="utf-8").replace(
            "<TargetName>Debug</TargetName>",
            """<TargetName>Debug</TargetName><TargetOption><TargetCommonOption>
            <Device>TestChip</Device><PackID>Vendor.Chip_DFP.1.0.0</PackID>
            <Cpu>IROM(0x08000000,0x20000) IRAM(0x20000000,0x4000)</Cpu>
            <FlashDriverDll>UL2CM3(-FN1 -FF0Chip -FS08000000 -FL020000 -FP0($$Device:TestChip$CMSIS\\Flash\\Chip.FLM))</FlashDriverDll>
            <OutputDirectory>Objects</OutputDirectory><OutputName>Debug</OutputName>
            <CreateExecutable>1</CreateExecutable><CreateHexFile>1</CreateHexFile>
            </TargetCommonOption><TargetArmAds>
            <Cads><VariousControls><Define>TEST_CHIP,USE_HAL_DRIVER</Define>
            <IncludePath>../Core/INC;../Drivers/Inc</IncludePath></VariousControls></Cads>
            <LDads><umfTarg>0</umfTarg><useFile>1</useFile><ScatterFile>demo.sct</ScatterFile></LDads>
            </TargetArmAds></TargetOption>""", 1).replace("<Group><Files>", "<Group><GroupName>Application</GroupName><Files>", 1)
        self.write(self.project, xml)
        self.write("Drivers/Inc/sdk.h", "/* header */\n")
        self.write("MDK-ARM/demo.sct", "LR_IROM1 0x08000000 0x20000 {\n"
                   " ER_IROM1 0x08000000 0x20000 { * (RESET, +First) }\n"
                   " RW_IRAM1 0x20000000 0x4000 { .ANY (+RW +ZI) }\n}\n")
        plan = {
            "status": "ok", "command": "plan", "modelFormat": "mcu-generation-model/1",
            "projectRoot": str(self.root), "request": {"projectName": "Debug"},
            "target": {"device": "TestChip", "memory": {"flashBytes": 0x20000, "ramBytes": 0x4000}},
            "ide": {"id": "MDK-ARM", "projectFile": self.project},
            "groups": [{"name": "Application", "files": ["../" + x for x in
                        [self.main, self.source, self.driver, self.startup]]}],
            "includes": ["../Core/INC", "../Drivers/Inc"], "defines": ["TEST_CHIP", "USE_HAL_DRIVER"],
            "files": [{"role": "linker", "target": "MDK-ARM/demo.sct", "params": {
                "loadRegion": "LR_IROM1", "rom": {"base": "0x08000000", "size": 0x20000},
                "ram": {"base": "0x20000000", "size": 0x4000}}}],
            "codegen": {"mdk": {"packId": "Vendor.Chip_DFP.1.0.0",
                                "flashAlgorithm": "CMSIS/Flash/Chip.FLM", "flashBytes": 0x20000}},
        }
        self.write("plan.json", json.dumps(plan))
        return xml

    def test_mdk_strict_check_matches_generation_plan(self):
        self.configure_ide()
        code, result = self.check("--generation-plan", str(self.root / "plan.json"), module=False)
        self.assertEqual((code, result["status"]), (0, "ok"), result)

    def test_mdk_generation_checks_group_order_paths_macros_and_flash(self):
        xml = self.configure_ide()
        cases = (
            ("<GroupName>Application</GroupName>", "<GroupName>Wrong</GroupName>", "mdk-plan-groups"),
            ("../Core/INC;../Drivers/Inc", "../Drivers/Inc;../Core/INC", "mdk-plan-includes"),
            ("TEST_CHIP,USE_HAL_DRIVER", "OTHER_CHIP,USE_HAL_DRIVER", "mdk-plan-defines"),
            ("Chip.FLM", "Other.FLM", "mdk-plan-flash-algorithm"),
            ("-FF0Chip", "-FF0Other", "mdk-flash-label"),
            ("<FileName>startup_demo.s", "<FileName>wrong.s", "mdk-source-name"),
            ("<useFile>1</useFile>", "<useFile>0</useFile>", "mdk-linker-config"),
            ("<CreateHexFile>1</CreateHexFile>", "<CreateHexFile>0</CreateHexFile>", "mdk-output"),
            ("<Define>TEST_CHIP", "<Define>{{device}}", "mdk-placeholder"),
        )
        for old, new, rule in cases:
            with self.subTest(rule=rule):
                self.write(self.project, xml.replace(old, new))
                code, result = self.check("--generation-plan", str(self.root / "plan.json"), module=False)
                self.assertEqual(code, 1)
                self.assertIn(("error", rule), self.rules(result))

    def test_mdk_existing_check_finds_missing_include_macro_and_flash_coverage(self):
        xml = self.configure_ide()
        self.write(self.project, xml.replace("../Drivers/Inc", "../Drivers/Wrong")
                   .replace("-FL020000", "-FL010000"))
        code, result = self.check("--check-ide", "--require-define", "USE_FULL_LL_DRIVER", module=False)
        self.assertEqual(code, 1)
        self.assertTrue({("error", "mdk-include-path"), ("error", "mdk-required-define"),
                         ("error", "mdk-flash-coverage")} <= self.rules(result))

    def test_mdk_scatter_regions_have_to_match_plan_and_memory(self):
        self.configure_ide()
        self.write("MDK-ARM/demo.sct", "LR_IROM1 0x08100000 0x20000 {\n"
                   " ER_IROM1 0x08100000 0x20000 { * (RESET, +First) }\n"
                   " RW_IRAM1 0x20000000 0x4000 { .ANY (+RW +ZI) }\n}\n")
        code, result = self.check("--generation-plan", str(self.root / "plan.json"), module=False)
        self.assertEqual(code, 1)
        self.assertTrue({("error", "mdk-plan-scatter"), ("error", "mdk-flash-coverage")} <= self.rules(result))

    def test_mdk_pack_validates_algorithm_metadata_and_reports_missing_install(self):
        self.configure_ide()
        pack = str(self.root / "Packs")
        install = "Packs/Vendor/Chip_DFP/1.0.0/"
        args = ("--check-ide", "--pack-root", pack)
        code, result = self.check(*args, module=False)
        self.assertEqual((code, self.rules(result)), (0, {("warning", "mdk-pack-unavailable")}))
        pdsc = install + "Vendor.Chip_DFP.pdsc"
        self.write(install + "CMSIS/Flash/Chip.FLM", "test fixture")
        declaration = ('<package><vendor>Vendor</vendor><name>Chip_DFP</name><devices><family>'
                       '<device Dname="TestChip"><algorithm name="CMSIS/Flash/Chip.FLM" '
                       'start="0x08000000" size="0x20000"/></device></family></devices></package>')
        self.write(pdsc, declaration)
        code, result = self.check(*args, module=False)
        self.assertEqual((code, result["status"]), (0, "ok"), result)
        self.write(pdsc, declaration.replace('Dname="TestChip"', 'Dname="OtherChip"'))
        code, result = self.check(*args, module=False)
        self.assertEqual((code, self.rules(result)), (1, {("error", "mdk-pack-algorithm")}))

if __name__ == "__main__":
    unittest.main()

#!/usr/bin/env python3
"""Check an incremental peripheral change against a Studio-style MDK project."""

import argparse
import json
from collections import defaultdict
from dataclasses import asdict, dataclass
from pathlib import Path
import re
import sys
import xml.etree.ElementTree as ET

from mdk_configuration import COMPILED_TYPES, check_mdk_configuration


IDENTIFIER = r"[A-Za-z_][A-Za-z_0-9]*"
TOKEN = re.compile(r"""//[^\n]*|/\*[\s\S]*?\*/|"(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*'""")
DIRECTIVE = re.compile(r"^[ \t]*#[ \t]*([a-z]+)\b[ \t]*(.*)$")
PLACEHOLDER = re.compile(r"\{\{\s*[A-Za-z_][\w.]*\s*\}\}|<%[=-]?.*?%>")
IRQ = re.compile(rf"^[ \t]*void\s+({IDENTIFIER}_IRQHandler)\s*\(\s*(?:void)?\s*\)\s*\{{", re.MULTILINE)
IRQ_ENABLE = re.compile(rf"\b(?:HAL_|LL_)?NVIC_EnableIRQ\s*\(\s*({IDENTIFIER})_IRQn\s*\)")
INIT = re.compile(rf"\bvoid\s+(Studio_({IDENTIFIER})_Init)\s*\(\s*(?:void)?\s*\)\s*\{{")
MSP = re.compile(rf"\bvoid\s+HAL_{IDENTIFIER}_MspInit\s*\([^;{{}}]*\)\s*\{{")
INSTANCE_GUARD = re.compile(rf"\bif\s*\(\s*{IDENTIFIER}->Instance\s*==\s*({IDENTIFIER})\s*\)\s*\{{")
DMA_SETUP = re.compile(r"\b(?:HAL_DMA_Init|HAL_DMA_ChannelMap|__HAL_LINKDMA|LL_DMA_Init|LL_DMA_ConfigTransfer"
                       r"|LL_DMA_SetDataTransferDirection|LL_DMA_ConfigAddresses|LL_SYSCFG_SetDMARemap)\s*\(")
DMA_CLOCK = re.compile(r"\b(?:__HAL_RCC_DMA1?_CLK_ENABLE\s*\(|LL_AHB1_GRP1_EnableClock\s*\([^;]*\bLL_AHB1_GRP1_PERIPH_DMA1?\b)")
MAIN = re.compile(r"\bmain\s*\([^;{}]*\)\s*\{")


@dataclass
class Diagnostic:
    severity: str
    rule: str
    path: str
    line: int | None
    message: str


@dataclass
class Source:
    path: str
    text: str

    def __post_init__(self):
        def blank(match):
            return re.sub(r"[^\n]", " ", match[0])

        self.lines = TOKEN.sub(lambda match: blank(match) if match[0].startswith("/") else match[0],
                               self.text).splitlines()
        syntax = TOKEN.sub(blank, self.text)
        directives = self.directives()
        guard = None
        nonempty = [index for index, line in enumerate(self.lines) if line.strip()]
        if len(nonempty) >= 3:
            first, second, last = nonempty[0], nonempty[1], nonempty[-1]
            opening = directives.get(first)
            closing = directives.get(last)
            if opening and opening[1] == "ifndef" and closing and closing[1] == "endif":
                name = opening[2].strip()
                definition = directives.get(second)
                depth = 0
                for index, directive in directives.items():
                    keyword = directive[1]
                    if keyword in ("if", "ifdef", "ifndef"):
                        depth += 1
                    elif keyword == "endif":
                        depth -= 1
                        if depth == 0:
                            if index == last and definition and definition[1] == "define" and definition[2].strip() == name:
                                guard = first
                            break
                    elif keyword in ("else", "elif") and depth == 1:
                        break

        self.conditional = set()
        code = []
        depth = 0
        continuation = False
        for index, line in enumerate(syntax.splitlines()):
            if depth:
                self.conditional.add(index + 1)
            directive = directives.get(index)
            code.append(" " * len(line) if directive or continuation else line)
            continuation = (directive is not None or continuation) and self.lines[index].endswith("\\")
            if directive:
                keyword = directive[1]
                if keyword in ("if", "ifdef", "ifndef") and index != guard:
                    depth += 1
                elif keyword == "endif":
                    depth = max(0, depth - 1)
        self.code = "\n".join(code)

    def directives(self):
        return {index: match for index, line in enumerate(self.lines)
                if (match := DIRECTIVE.match(line))}

    def matches(self, pattern, start=0, end=None):
        return [self.code.count("\n", 0, match.start()) + 1
                for match in pattern.finditer(self.code, start, len(self.code) if end is None else end)]

    def in_main(self, pattern):
        main = MAIN.search(self.code)
        if not main:
            return []
        start = main.end()
        return self.matches(pattern, start, block_end(self.code, start))


def block_end(code, start):
    depth = 1
    for brace in re.finditer(r"[{}]", code[start:]):
        depth += 1 if brace[0] == "{" else -1
        if depth == 0:
            return start + brace.start()
    return start


def read_text(path):
    try:
        return path.read_text(encoding="utf-8-sig")
    except UnicodeDecodeError:
        return path.read_text(encoding="latin-1")


def project_path(root, value):
    path = (root / value.replace("\\", "/")).resolve()
    if not path.is_relative_to(root):
        raise ValueError(f"Path is outside the workspace: {value}")
    return path


def mdk_target(project, target_name):
    tree = ET.parse(project)
    if tree.getroot().tag != "Project":
        raise ValueError("Expected MDK Project root node")
    targets = [target for target in tree.findall("./Targets/Target")
               if target.findtext("TargetName") == target_name]
    if len(targets) != 1:
        raise ValueError(f"Expected one MDK target named {target_name!r}, found {len(targets)}")
    return targets[0]


def mdk_files(project, target):
    files = defaultdict(list)
    for group in target.findall("./Groups/Group"):
        group_enabled = group.findtext("./GroupOption/CommonProperty/IncludeInBuild", "").strip() != "0"
        for file in group.findall("./Files/File"):
            value = file.findtext("FilePath", "").strip()
            if value:
                path = (project.parent / value.replace("\\", "/")).resolve()
                enabled = group_enabled and file.findtext("./FileOption/CommonProperty/IncludeInBuild", "").strip() != "0"
                file_type = file.findtext("FileType", "1").strip()
                suffix = path.suffix.lower()
                build_types = ("1", "8") if suffix == ".c" else (COMPILED_TYPES.get(suffix, "2" if suffix == ".asm" else file_type),)
                files[path].append(enabled and file_type in build_types)
    return files


def check(root, args, diagnostics):
    def add(rule, path, message, line=None, severity="error"):
        diagnostics.append(Diagnostic(severity, rule, path, line, message))

    def display(path):
        return path.relative_to(root).as_posix()

    def read(path):
        return Source(display(path), read_text(path))

    def check_expected(source, lines, rule, label, *, unique=False):
        definite = [line for line in lines if line not in source.conditional]
        if not lines:
            add(f"missing-{rule}", source.path, f"Missing {label}")
        if unique and len(definite) > 1:
            add(f"duplicate-{rule}", source.path, f"Repeated {label}", definite[1])
        conditional = [line for line in lines if line in source.conditional]
        if conditional:
            add(f"conditional-{rule}", source.path, f"Check active branches for {label}",
                conditional[0], "warning")

    project = project_path(root, args.project)
    if project.suffix.lower() not in (".uvprojx", ".uvproj"):
        raise ValueError("--project must identify an MDK .uvprojx or .uvproj file")
    target = mdk_target(project, args.target)
    registered = mdk_files(project, target)
    if args.check_ide or args.generation_plan or args.require_define or args.pack_root:
        check_mdk_configuration(root, project, target, registered, args, add)
    modules = []
    changed = {project_path(root, value) for value in args.changed}
    drivers = {project_path(root, value) for value in args.driver}
    if any(path.suffix.lower() != ".c" for path in drivers):
        raise ValueError("--driver must identify a C source file")
    hal_config = project_path(root, args.hal_config) if args.hal_config else None
    main_path = project_path(root, "Core/SRC/main.c")
    for module in dict.fromkeys(args.module):
        basename, separator, symbol = module.partition(":")
        if not separator or not re.fullmatch(r"[a-z][a-z0-9_]*", basename) or not re.fullmatch(r"Studio_[A-Za-z_0-9]+_Init", symbol):
            raise ValueError("--module requires lower-case file stem:Studio_<instance>_Init")
        source = project_path(root, f"Core/SRC/{basename}.c")
        header = project_path(root, f"Core/INC/{basename}.h")
        modules.append((source, header, symbol))
        changed.update((source, header, main_path))
    if hal_config:
        changed.add(hal_config)

    for path in sorted(changed | drivers):
        if not path.is_file():
            add("missing-file", display(path), "Expected file does not exist")
        if path.suffix.lower() != ".c":
            continue
        entries = registered.get(path, [])
        if not entries:
            add("missing-registration", display(path), f"No C source entry in MDK target {args.target!r}")
        elif not any(entries):
            add("excluded-from-build", display(path), f"No enabled C source entry in MDK target {args.target!r}")
        if len(entries) > 1:
            add("duplicate-registration", display(path), f"Repeated file registration in MDK target {args.target!r}")

    sources = {path: read(path) for path in sorted(changed)
               if path.is_file() and path.suffix.lower() in (".c", ".h")}
    for source in sources.values():
        for line, text in enumerate(source.text.splitlines(), 1):
            if PLACEHOLDER.search(text):
                add("template-placeholder", source.path, "Unrendered source template marker", line)

    checked_includes = set()
    for source, header, symbol in modules:
        signature = rf"^[ \t]*void\s+{re.escape(symbol)}\s*\(\s*(?:void)?\s*\)\s*"
        declaration = re.compile(signature + ";", re.MULTILINE)
        definition = re.compile(signature + r"\{", re.MULTILINE)
        if header in sources:
            check_expected(sources[header], sources[header].matches(declaration), "init-declaration", f"{symbol} declaration")
        if source in sources:
            check_expected(sources[source], sources[source].matches(definition), "init-definition", f"{symbol} definition", unique=True)
        if main_path in sources:
            main = sources[main_path]
            if header not in checked_includes:
                include = rf'["<](?:[^">]+[/\\])?{re.escape(header.name)}[">]'
                lines = [index + 1 for index, directive in main.directives().items()
                         if directive[1] == "include" and re.fullmatch(include, directive[2].strip())]
                check_expected(main, lines, "module-include", f"{header.name} include", unique=True)
                checked_includes.add(header)
            call = re.compile(rf"\b{re.escape(symbol)}\s*\(\s*\)\s*;")
            check_expected(main, main.in_main(call), "init-call", f"{symbol} call in main()", unique=True)

    if hal_config in sources:
        config = sources[hal_config]
        for macro in dict.fromkeys(args.hal_module):
            lines = []
            for index, directive in config.directives().items():
                keyword = directive[1]
                if keyword not in ("define", "undef") or directive[2].split()[:1] != [macro]:
                    continue
                line = index + 1
                if line not in config.conditional:
                    lines = [line] if keyword == "define" else []
                elif lines or keyword == "define":
                    lines.append(line)
            check_expected(config, lines, "hal-module", f"#define {macro}")

    core = project_path(root, "Core/SRC")
    active = []
    for path in sorted(core.rglob("*")):
        if path.suffix.lower() != ".c" or not path.is_file():
            continue
        path = project_path(root, display(path))
        entries = registered.get(path, [])
        if any(entries):
            active.append(sources.get(path) or read(path))
        elif path in changed or path in drivers:
            continue
        elif entries:
            add("excluded-core-source", display(path),
                f"C source has no enabled C build entry in MDK target {args.target!r}", severity="warning")
        else:
            add("unregistered-core-source", display(path),
                f"C source is absent from MDK target {args.target!r}", severity="warning")

    startup = [path for path, entries in registered.items()
               if any(entries) and path.suffix.lower() in (".s", ".asm")
               and path.stem.lower().startswith("startup") and path.is_relative_to(root)]
    check_irqs(active, startup, root, add)
    main = next((source for source in active if source.path == display(main_path)), None)
    if main:
        check_dma_order(main, active, add)


def startup_vectors(path):
    """Read the direct ARMASM DCD entries inside the startup vector table."""
    vectors = set()
    in_table = False
    for text in read_text(path).splitlines():
        line = text.split(";", 1)[0].strip()
        if not line:
            continue
        if re.match(r"^__Vectors(?:\s|:|$)", line):
            in_table = True
            line = line[len("__Vectors"):].lstrip(": ")
            if not line.strip():
                continue
        if not in_table:
            continue
        if line.rstrip(":") == "__Vectors_End":
            return vectors or None
        entry = re.fullmatch(r"DCD\s+(.+)", line, re.IGNORECASE)
        if not entry:
            return None
        for value in entry[1].split(","):
            value = value.strip()
            if not re.fullmatch(rf"(?:{IDENTIFIER}|0|0[xX]0+)", value):
                return None
            if value.endswith("_IRQHandler"):
                vectors.add(value)
    return None


def check_irqs(sources, startup, root, add):
    definitions = defaultdict(list)
    enables = defaultdict(list)
    for source in sources:
        for pattern, table in ((IRQ, definitions), (IRQ_ENABLE, enables)):
            for match in pattern.finditer(source.code):
                name = match[1] if pattern is IRQ else match[1] + "_IRQHandler"
                line = source.code.count("\n", 0, match.start()) + 1
                table[name].append((source.path, line, line in source.conditional))
        for index, directive in source.directives().items():
            if directive[1] == "define" and "_IRQHandler" in directive[2]:
                add("macro-irq", source.path, "Check handler definitions after macro expansion", index + 1, "warning")

    if not (definitions or enables):
        return
    vectors = None
    if len(startup) == 1 and startup[0].is_file():
        vectors = startup_vectors(startup[0])
    startup_path = startup[0].relative_to(root).as_posix() if len(startup) == 1 else "."
    if vectors is None:
        add("startup-vectors-unverified", startup_path,
            "Cannot verify the MDK target's ARMASM startup vector table", severity="warning")

    for symbol in sorted(definitions.keys() | enables.keys()):
        handlers = definitions[symbol]
        calls = enables[symbol]
        definite = [(path, line) for path, line, conditional in handlers if not conditional]
        conditional = [(path, line) for path, line, conditional in handlers if conditional]
        if len(definite) > 1:
            path, line = definite[1]
            locations = ", ".join(f"{file}:{number}" for file, number in definite)
            add("duplicate-irq", path, f"Multiple {symbol} definitions: {locations}", line)
        if conditional:
            path, line = conditional[0]
            add("conditional-irq", path, f"Check active branches for {symbol}", line, "warning")

        if handlers and vectors is not None and symbol not in vectors:
            path, line = (definite or conditional)[0]
            add("irq-not-in-vector-table", path, f"{symbol} is absent from {startup_path}", line,
                "error" if definite else "warning")
            continue
        if not handlers:
            path, line, _ = calls[0]
            add("missing-irq-handler", path, f"No visible {symbol} definition for the NVIC enable", line, "warning")
        elif not calls:
            path, line, _ = handlers[0]
            add("missing-irq-enable", path, f"No visible NVIC enable for {symbol}", line, "warning")
        elif not definite or all(conditional for _, _, conditional in calls):
            path, line, _ = calls[0]
            add("conditional-irq-pair", path, f"Check active branches for the NVIC enable and {symbol}", line, "warning")


def needs_shared_dma(code, start):
    """DMA setup in this block that is not preceded by its own DMA clock enable."""
    setup = DMA_SETUP.search(code, start, block_end(code, start))
    return bool(setup) and not DMA_CLOCK.search(code, start, setup.start())


def dma_initializers(sources):
    for source in sources:
        code = source.code
        # Match the instance guard in common HAL MSP callbacks, including shared callbacks.
        msp_instances = set()
        for msp in MSP.finditer(code):
            end = block_end(code, msp.end())
            for guard in INSTANCE_GUARD.finditer(code, msp.end(), end):
                if needs_shared_dma(code, guard.end()):
                    msp_instances.add(guard[1])
        for init in INIT.finditer(code):
            if init[2] in msp_instances or needs_shared_dma(code, init.end()):
                yield init[1]


def check_dma_order(main, sources, add):
    dependent = set(dma_initializers(sources)) - {"Studio_DMA_Init"}
    entry = MAIN.search(main.code)
    if not dependent or entry is None:
        return
    start = entry.end()
    end = block_end(main.code, start)
    tokens = re.compile(rf"[{{}}]|\b(Studio_{IDENTIFIER}_Init)\s*\(\s*\)\s*;")
    nesting = 0
    dma_ready = False
    for token in tokens.finditer(main.code, start, end):
        if token[0] in "{}":
            nesting += 1 if token[0] == "{" else -1
            continue
        line = main.code.count("\n", 0, token.start()) + 1
        if token[1] == "Studio_DMA_Init":
            previous = main.code[:token.start()].rstrip()[-1:]
            if nesting == 0 and previous in "{;}" and line not in main.conditional:
                dma_ready = True
        elif token[1] in dependent and not dma_ready:
            add("dma-init-order", main.path,
                f"Verify shared DMA setup before {token[1]}: no earlier direct Studio_DMA_Init call",
                line, "warning")


class Parser(argparse.ArgumentParser):
    def error(self, message):
        raise ValueError(message)


def main():
    parser = Parser(description=__doc__)
    parser.add_argument("--workspace", required=True, type=Path)
    parser.add_argument("--project", required=True, help="MDK project path relative to the workspace")
    parser.add_argument("--target", required=True, help="Exact MDK target name")
    parser.add_argument("--module", action="append", default=[], help="File stem:Studio_<instance>_Init")
    parser.add_argument("--changed", action="append", default=[], help="Additional changed file relative to the workspace")
    parser.add_argument("--hal-config", help="HAL config header relative to the workspace")
    parser.add_argument("--hal-module", action="append", default=[], help="Expected enabled HAL module macro")
    parser.add_argument("--driver", action="append", default=[], help="Required SDK C source relative to the workspace")
    parser.add_argument("--check-ide", action="store_true", help="Check the selected MDK target configuration")
    parser.add_argument("--generation-plan", type=Path, help="Compare a fresh project against its generator plan JSON")
    parser.add_argument("--require-define", action="append", default=[], help="Required target C macro, optionally NAME=value")
    parser.add_argument("--pack-root", type=Path, help="Keil Pack root containing vendor/pack/version folders")
    parser.add_argument("--json", action="store_true", help="Emit the JSON receipt (default)")
    args = None
    diagnostics = []
    error = None
    try:
        args = parser.parse_args()
        root = args.workspace.resolve(strict=True)
        if not root.is_dir():
            raise ValueError("--workspace must be a directory")
        if args.hal_module and (not args.hal_config or any(not re.fullmatch(IDENTIFIER, name) for name in args.hal_module)):
            raise ValueError("--hal-module requires a C macro name and --hal-config")
        check(root, args, diagnostics)
    except (ValueError, OSError, ET.ParseError) as exc:
        diagnostics.append(Diagnostic("error", "invalid-input", args.project if args else "", None, str(exc)))
        error = {"code": "invalid_input", "message": str(exc)}
        code = 2
    else:
        code = int(any(item.severity == "error" for item in diagnostics))
        if code:
            error = {"code": "peripheral_check_failed", "message": "Peripheral integration has errors"}

    summary = "Peripheral integration needs review" if diagnostics else "Peripheral check passed"
    receipt = {
        "status": "error" if error else "needs_review" if diagnostics else "ok",
        "action": "check-peripheral",
        "summary": error["message"] if error else summary,
        "details": {"target": args.target if args else None,
                    "diagnostics": [asdict(item) for item in diagnostics]},
    }
    if error:
        receipt["error"] = error
    print(json.dumps(receipt, ensure_ascii=True))
    return code


if __name__ == "__main__":
    sys.exit(main())

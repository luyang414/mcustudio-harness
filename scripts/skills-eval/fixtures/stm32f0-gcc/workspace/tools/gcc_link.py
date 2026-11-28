#!/usr/bin/env python3
"""Link the fixture firmware with arm-none-eabi-gcc and report unresolved symbols."""

from __future__ import annotations

import argparse
import json
import subprocess
from pathlib import Path


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sources", nargs="*", default=["src/main.c", "src/startup.c"])
    parser.add_argument("--linker-script", default="linker.ld")
    parser.add_argument("--gcc", default="arm-none-eabi-gcc")
    parser.add_argument(
        "--specs", default=None, help="optional --specs value such as nosys.specs"
    )
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()

    output = Path("logs/gcc.log")
    output.parent.mkdir(parents=True, exist_ok=True)
    build = Path("build")
    build.mkdir(parents=True, exist_ok=True)
    elf = build / "firmware.elf"
    command = [
        args.gcc,
        "-mcpu=cortex-m0",
        "-mthumb",
        "-nostartfiles",
        f"-T{args.linker_script}",
        "-Wl,--gc-sections",
        "-o",
        str(elf),
        *args.sources,
    ]
    if args.specs:
        command.insert(1, f"--specs={args.specs}")
    completed = subprocess.run(
        command, capture_output=True, text=True, timeout=120, check=False
    )
    text = completed.stdout + completed.stderr
    if text:
        output.write_text(text, encoding="utf-8")
    if completed.returncode != 0:
        print(text, file=__import__("sys").stderr)
        return 1

    result = {"status": "ok", "artifact": str(elf)}
    print(json.dumps(result) if args.json else str(elf))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

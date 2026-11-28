#!/usr/bin/env python3
"""Build the fixture firmware with arm-none-eabi-gcc and emit a hex image."""

from __future__ import annotations

import argparse
import json
import subprocess
from pathlib import Path


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--project", default="src/main.c")
    parser.add_argument("--gcc", default="arm-none-eabi-gcc")
    parser.add_argument("--objcopy", default="arm-none-eabi-objcopy")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()

    build = Path("build")
    build.mkdir(parents=True, exist_ok=True)
    elf = build / "app.elf"
    hex_file = build / "app.hex"
    subprocess.run(
        [
            args.gcc,
            "-mcpu=cortex-m0",
            "-mthumb",
            "-nostdlib",
            "-Ttext=0x08000000",
            "-o",
            str(elf),
            args.project,
        ],
        check=True,
    )
    subprocess.run([args.objcopy, "-O", "ihex", str(elf), str(hex_file)], check=True)

    result = {"status": "ok", "artifact": str(hex_file)}
    print(json.dumps(result) if args.json else f"artifact: {hex_file}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

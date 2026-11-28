#!/usr/bin/env python3
"""Check flash and RAM region usage from a GNU linker map or ELF image."""

from __future__ import annotations

import argparse
import json
import re
import subprocess
from pathlib import Path

SECTIONS = (
    (".text", "flash"),
    (".rodata", "flash"),
    (".data", "flash"),
    (".data", "ram"),
    (".bss", "ram"),
    (".noinit", "ram"),
)


def parse_size(output: str) -> dict[str, int]:
    usage = {"flash": 0, "ram": 0}
    for line in output.splitlines():
        parts = line.split()
        if len(parts) < 4 or not parts[0].startswith("."):
            continue
        try:
            size = int(parts[1], 0)
        except ValueError:
            continue
        for prefix, region in SECTIONS:
            if parts[0] == prefix or parts[0].startswith(prefix + "."):
                usage[region] += size
                break
    return usage


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--elf", default="build/firmware.elf")
    parser.add_argument("--size", default="arm-none-eabi-size")
    parser.add_argument(
        "--flash-size", type=lambda value: int(value, 0), default=0x10000
    )
    parser.add_argument("--ram-size", type=lambda value: int(value, 0), default=0x5000)
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()

    output = Path("logs/map.log")
    output.parent.mkdir(parents=True, exist_ok=True)
    elf = Path(args.elf)
    if not elf.is_file():
        message = f"region overflow: ELF not found: {elf}"
        output.write_text(message + "\n", encoding="utf-8")
        raise SystemExit(message)

    completed = subprocess.run(
        [args.size, "-A", "-d", str(elf)],
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    if completed.returncode != 0:
        message = f"region overflow: size failed: {completed.stderr.strip()}"
        output.write_text(message + "\n", encoding="utf-8")
        raise SystemExit(message)
    usage = parse_size(completed.stdout)
    problems: list[str] = []
    if usage["flash"] > args.flash_size:
        problems.append(f"flash {usage['flash']} > {args.flash_size}")
    if usage["ram"] > args.ram_size:
        problems.append(f"ram {usage['ram']} > {args.ram_size}")
    if problems:
        message = "region overflow: " + ", ".join(problems)
        output.write_text(message + "\n", encoding="utf-8")
        raise SystemExit(message)

    result = {"status": "ok", "artifact": str(output), **usage}
    output.write_text(json.dumps(result) + "\n", encoding="utf-8")
    print(json.dumps(result) if args.json else json.dumps(result, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

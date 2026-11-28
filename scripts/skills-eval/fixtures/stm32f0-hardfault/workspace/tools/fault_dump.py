#!/usr/bin/env python3
"""Dump Cortex-M fault registers through the active GDB session."""

from __future__ import annotations

import argparse
import json
import subprocess
from pathlib import Path


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--elf", default="build/firmware.elf")
    parser.add_argument("--server", default="localhost:3333")
    parser.add_argument("--gdb", default="arm-none-eabi-gdb")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()

    commands = [
        "set pagination off",
        f"target remote {args.server}",
        "info registers pc lr xpsr",
        "p/x *(unsigned int *)0xE000ED28",
        "bt",
        "detach",
        "quit",
    ]
    completed = subprocess.run(
        [
            args.gdb,
            "-batch",
            *sum((["-ex", command] for command in commands), []),
            args.elf,
        ],
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
    )
    if completed.returncode != 0:
        raise SystemExit(f"fault dump failed: {completed.stderr.strip()}")

    output = Path("logs/fault.json")
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(completed.stdout, encoding="utf-8")
    result = {"status": "ok", "artifact": str(output)}
    print(json.dumps(result) if args.json else completed.stdout)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

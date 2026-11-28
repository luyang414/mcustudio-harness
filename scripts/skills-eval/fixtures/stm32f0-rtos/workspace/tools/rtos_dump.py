#!/usr/bin/env python3
"""Capture FreeRTOS task and stack state through the active GDB session."""

from __future__ import annotations

import argparse
import json
import subprocess
from pathlib import Path


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--elf", default="build/firmware.elf")
    parser.add_argument("--gdb", default="arm-none-eabi-gdb")
    parser.add_argument("--server", default="localhost:3333")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()

    script = "\n".join(
        [
            "set pagination off",
            f"target remote {args.server}",
            "info threads",
            "thread apply all bt 8",
            "info registers pc sp",
            "detach",
            "quit",
        ]
    )
    output = Path("logs/rtos.log")
    output.parent.mkdir(parents=True, exist_ok=True)
    completed = subprocess.run(
        [args.gdb, "-batch", "-ex", script, args.elf],
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    output.write_text(completed.stdout + completed.stderr, encoding="utf-8")
    if completed.returncode != 0:
        raise SystemExit(f"RTOS dump failed: {completed.stderr.strip()}")
    result = {"status": "ok", "artifact": str(output)}
    print(json.dumps(result) if args.json else completed.stdout)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

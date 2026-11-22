"""Identify RTOS symbol hints and count stack fill in saved artifacts."""

from __future__ import annotations

import argparse
import json
import re
from pathlib import Path


SIGNATURES = {
    "freertos": {"pxCurrentTCB", "pxReadyTasksLists", "vTaskStartScheduler", "xTaskGetCurrentTaskHandle"},
    "rt-thread": {"rt_thread_init", "rt_thread_startup", "rt_system_scheduler_start", "rt_thread_self"},
    "zephyr": {"_kernel", "z_cstart", "z_thread_entry", "z_setup_new_thread", "k_thread_create"},
}
DEFINED_SYMBOL = re.compile(r"^(\S+)\s+([a-zA-Z?])\s+[0-9a-fA-F]+(?:\s+[0-9a-fA-F]+)?\s*$")


def identify(path: Path) -> dict:
    symbols = set()
    with path.open(encoding="utf-8-sig", errors="replace") as listing:
        for line in listing:
            match = DEFINED_SYMBOL.fullmatch(line.rstrip("\n"))
            if match and match[2] not in {"U", "?"}:
                symbols.add(match[1])
            elif line.strip():
                raise ValueError("expected GNU nm --format=posix --defined-only output")
    matches = {kernel: sorted(names & symbols) for kernel, names in SIGNATURES.items()}
    return {
        "listing": str(path.resolve()),
        "definedSymbolCount": len(symbols),
        "signatureMatches": matches,
        "candidates": [kernel for kernel, names in matches.items() if len(names) >= 2],
    }


def stack_fill(path: Path, size: int, growth: str, fill: int) -> dict:
    if size <= 0:
        raise ValueError("--size must be positive")
    if not 0 <= fill <= 255:
        raise ValueError("--fill must be a byte from 0 to 255")
    actual_size = path.stat().st_size
    if actual_size != size:
        raise ValueError(f"dump has {actual_size} bytes, expected {size}")

    data = path.read_bytes()
    if len(data) != size:
        raise ValueError("dump length changed during capture analysis")
    marker = bytes([fill])
    remainder = data.lstrip(marker) if growth == "down" else data.rstrip(marker)
    return {
        "dump": str(path.resolve()),
        "sizeBytes": size,
        "growth": growth,
        "fillByte": fill,
        "countedFrom": "low-address" if growth == "down" else "high-address",
        "contiguousFillBytes": size - len(remainder),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    subcommands = parser.add_subparsers(dest="action", required=True)
    subcommands.add_parser("identify").add_argument("symbols", type=Path)
    stack_parser = subcommands.add_parser("stack-fill")
    stack_parser.add_argument("dump", type=Path)
    stack_parser.add_argument("--size", type=int, required=True)
    stack_parser.add_argument("--growth", choices=("down", "up"), required=True)
    stack_parser.add_argument("--fill", type=lambda value: int(value, 0), required=True)
    args = parser.parse_args()
    try:
        report = identify(args.symbols) if args.action == "identify" else stack_fill(
            args.dump, args.size, args.growth, args.fill,
        )
    except (OSError, ValueError) as exc:
        parser.exit(1, f"rtos-evidence: {exc}\n")
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()

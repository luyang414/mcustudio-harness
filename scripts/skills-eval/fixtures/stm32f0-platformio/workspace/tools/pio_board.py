#!/usr/bin/env python3
"""Look up a PlatformIO board definition and print its MCU and memory layout."""

from __future__ import annotations

import argparse
import json
import subprocess
from pathlib import Path


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--board", default="genericSTM32F103C8")
    parser.add_argument("--pio", default="pio")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()

    output = Path("logs/pio.log")
    output.parent.mkdir(parents=True, exist_ok=True)
    completed = subprocess.run(
        [args.pio, "boards", args.board],
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    text = completed.stdout + completed.stderr
    output.write_text(text, encoding="utf-8")
    if completed.returncode != 0 or "Unknown board" in text or args.board not in text:
        raise SystemExit(text.strip() or f"Unknown board: {args.board}")

    result = {"status": "ok", "artifact": str(output), "board": args.board}
    print(json.dumps(result) if args.json else text)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

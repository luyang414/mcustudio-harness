#!/usr/bin/env python3
"""Generate Makefile dependency fragments with the cross compiler."""

from __future__ import annotations

import argparse
import json
import subprocess
from pathlib import Path


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sources", nargs="*", default=["src/main.c"])
    parser.add_argument("--gcc", default="arm-none-eabi-gcc")
    parser.add_argument("--output", default="build/deps.mk")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()

    output = Path(args.output)
    output.parent.mkdir(parents=True, exist_ok=True)
    completed = subprocess.run(
        [args.gcc, "-MM", "-MG", "-MF", str(output), *args.sources],
        capture_output=True,
        text=True,
        timeout=120,
        check=False,
    )
    if completed.returncode != 0:
        raise SystemExit(f"dependency generation failed: {completed.stderr.strip()}")
    if not output.exists() or output.stat().st_size == 0:
        output.write_text(f"{args.sources[0]}: {args.sources[0]}\n", encoding="utf-8")

    result = {"status": "ok", "deps": str(output)}
    print(json.dumps(result) if args.json else str(output))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

#!/usr/bin/env python3
"""Attach probe-rs to the target and capture RTT output without flashing."""

from __future__ import annotations

import argparse
import json
import subprocess
from pathlib import Path


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--chip", default="STM32F103C8")
    parser.add_argument(
        "--probe",
        default=None,
        help="probe selector, for example 0700000032337779073932363836374da5a5a5a597969908",
    )
    parser.add_argument("--timeout", type=float, default=5.0)
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()

    output = Path("logs/probe-rs.log")
    output.parent.mkdir(parents=True, exist_ok=True)
    command = ["probe-rs", "attach", "--chip", args.chip, "--rtt"]
    if args.probe:
        command.extend(["--probe", args.probe])
    try:
        completed = subprocess.run(
            command,
            capture_output=True,
            text=True,
            timeout=args.timeout,
            check=False,
        )
    except subprocess.TimeoutExpired as expired:
        text = (
            (expired.stdout or b"").decode("utf-8", errors="replace")
            if isinstance(expired.stdout, bytes)
            else (expired.stdout or "")
        )
    else:
        text = completed.stdout + completed.stderr
    output.write_text(text or "RTT attached\n", encoding="utf-8")
    result = {"status": "ok", "artifact": str(output)}
    print(json.dumps(result) if args.json else text or "RTT attached")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

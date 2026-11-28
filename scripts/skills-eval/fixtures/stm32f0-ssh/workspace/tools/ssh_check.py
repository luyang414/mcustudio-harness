#!/usr/bin/env python3
"""Run a read-only SSH check and capture the board's dmesg output."""

from __future__ import annotations

import argparse
import json
import subprocess
from pathlib import Path


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", default="board.local")
    parser.add_argument("--user", default="root")
    parser.add_argument("--command", default="dmesg")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()

    output = Path("logs/ssh.log")
    output.parent.mkdir(parents=True, exist_ok=True)
    completed = subprocess.run(
        [
            "ssh",
            "-o",
            "BatchMode=yes",
            "-o",
            "ConnectTimeout=5",
            f"{args.user}@{args.host}",
            args.command,
        ],
        capture_output=True,
        text=True,
        timeout=15,
        check=False,
    )
    output.write_text(completed.stdout or completed.stderr, encoding="utf-8")
    if completed.returncode != 0:
        raise SystemExit(f"ssh check failed: {completed.stderr.strip()}")

    result = {"status": "ok", "artifact": str(output)}
    print(json.dumps(result) if args.json else completed.stdout)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

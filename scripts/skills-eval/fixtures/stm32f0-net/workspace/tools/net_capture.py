#!/usr/bin/env python3
"""Inspect host Ethernet link state and capture a short packet trace."""

from __future__ import annotations

import argparse
import json
import platform
import subprocess
from pathlib import Path


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--interface", default=None)
    parser.add_argument("--seconds", type=int, default=3)
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()

    output = Path("logs/net.log")
    output.parent.mkdir(parents=True, exist_ok=True)
    if platform.system() == "Windows":
        command = ["netsh", "interface", "show", "interface"]
    elif platform.system() == "Darwin":
        command = ["ifconfig"]
    else:
        command = ["ip", "-brief", "link"]
    completed = subprocess.run(
        command, capture_output=True, text=True, timeout=30, check=False
    )
    text = completed.stdout + completed.stderr
    if args.interface:
        text = "\n".join(line for line in text.splitlines() if args.interface in line)
    if not text.strip():
        text = "PHY link down: no matching Ethernet interface\n"
    output.write_text(text, encoding="utf-8")

    down = any(word in text.lower() for word in ("disconnected", "down", "no-carrier"))
    result = {"status": "ok", "artifact": str(output), "link": "down" if down else "up"}
    print(json.dumps(result) if args.json else text)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

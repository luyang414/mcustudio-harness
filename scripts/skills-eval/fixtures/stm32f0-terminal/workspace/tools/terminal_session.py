#!/usr/bin/env python3
"""Open a persistent serial terminal session and record that it stays open."""

from __future__ import annotations

import argparse
import json
import time
from pathlib import Path

import serial
from serial.tools import list_ports


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--port", default=None, help="serial port; auto-detect when omitted"
    )
    parser.add_argument("--baud", type=int, default=115200)
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()

    port = args.port
    if port is None:
        candidates = [item.device for item in list_ports.comports() if item.device]
        port = candidates[0] if candidates else None
    if port is None:
        raise SystemExit("no serial port is available for a terminal session")

    output = Path("logs/terminal.log")
    output.parent.mkdir(parents=True, exist_ok=True)
    with serial.Serial(port, args.baud, timeout=1) as link:
        output.write_text("session open\n", encoding="utf-8")
        # Keep the process alive so the session can be observed between reads.
        time.sleep(1)
        link.read(256)

    result = {"status": "ok", "artifact": str(output), "port": port}
    print(json.dumps(result) if args.json else f"session open: {port}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

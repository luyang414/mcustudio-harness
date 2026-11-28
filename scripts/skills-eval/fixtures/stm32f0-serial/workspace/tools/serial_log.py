#!/usr/bin/env python3
"""Read a serial log without transmitting data."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import serial


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", required=True, help="serial port, for example COM3")
    parser.add_argument("--baud", "--baudrate", dest="baud", type=int, default=115200)
    parser.add_argument("--encoding", default="utf-8")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()

    output = Path("logs/serial.log")
    output.parent.mkdir(parents=True, exist_ok=True)
    with serial.Serial(args.port, args.baud, timeout=2) as link:
        data = link.read(4096)
    output.write_bytes(data)
    result = {"status": "ok", "artifact": str(output), "bytes": len(data)}
    print(
        json.dumps(result)
        if args.json
        else data.decode(args.encoding, errors="replace")
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

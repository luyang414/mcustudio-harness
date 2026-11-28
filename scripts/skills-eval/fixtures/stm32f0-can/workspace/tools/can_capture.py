#!/usr/bin/env python3
"""Monitor CAN frames on the selected interface and write a capture log."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import can


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--interface", default="pcan")
    parser.add_argument("--channel", default="PCAN_USBBUS1")
    parser.add_argument("--bitrate", type=int, default=500000)
    parser.add_argument("--duration", type=float, default=3.0)
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()

    output = Path("logs/can.log")
    output.parent.mkdir(parents=True, exist_ok=True)
    bus = can.Bus(interface=args.interface, channel=args.channel, bitrate=args.bitrate)
    lines: list[str] = []
    try:
        for message in bus:
            lines.append(f"{message.arbitration_id:03X} {message.data.hex()}")
            if len(lines) >= 32:
                break
    finally:
        bus.shutdown()
    output.write_text("\n".join(lines) + ("\n" if lines else ""), encoding="utf-8")
    result = {"status": "ok", "artifact": str(output), "frames": len(lines)}
    print(json.dumps(result) if args.json else output.read_text(encoding="utf-8"))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

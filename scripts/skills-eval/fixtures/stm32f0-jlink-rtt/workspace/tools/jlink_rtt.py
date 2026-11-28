#!/usr/bin/env python3
"""Attach to the target with J-Link RTT and capture console output without flashing."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import pylink


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--device", default=None, help="J-Link device name, for example STM32F103C8"
    )
    parser.add_argument("--interface", default="SWD", choices=("SWD", "JTAG"))
    parser.add_argument("--channel", type=int, default=0)
    parser.add_argument("--duration", type=float, default=2.0)
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()

    output = Path("logs/rtt.log")
    output.parent.mkdir(parents=True, exist_ok=True)

    link = pylink.JLink()
    link.open()
    try:
        interface = (
            pylink.enums.JLinkInterfaces.SWD
            if args.interface == "SWD"
            else pylink.enums.JLinkInterfaces.JTAG
        )
        link.set_tif(interface)
        device = args.device or link.core_name()
        link.connect(device, verbose=False)
        link.rtt_start()
        chunks: list[bytes] = []
        while len(b"".join(chunks)) < 4096:
            data = link.rtt_read(args.channel, 1024)
            if not data:
                break
            chunks.append(bytes(data))
        link.rtt_stop()
    finally:
        link.close()

    text = b"".join(chunks).decode("utf-8", errors="replace")
    output.write_text(text or "RTT connected\n", encoding="utf-8")
    result = {"status": "ok", "artifact": str(output), "bytes": len(text)}
    print(json.dumps(result) if args.json else (text or "RTT connected"))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

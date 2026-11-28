#!/usr/bin/env python3
"""Report the configured ESP-IDF target and the serial ports available for flashing."""

from __future__ import annotations

import argparse
import json
import re
from pathlib import Path

import serial.tools.list_ports


def configured_target(root: Path) -> str | None:
    for name in ("sdkconfig", "sdkconfig.defaults", "sdkconfig.ci"):
        path = root / name
        if not path.is_file():
            continue
        match = re.search(
            r"^CONFIG_IDF_TARGET=\"?([A-Za-z0-9_-]+)\"?",
            path.read_text(encoding="utf-8", errors="replace"),
            re.MULTILINE,
        )
        if match:
            return match.group(1)
    return None


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--project", default=".")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()

    output = Path("logs/idf.log")
    output.parent.mkdir(parents=True, exist_ok=True)
    root = Path(args.project)
    ports = [port.device for port in serial.tools.list_ports.comports() if port.device]
    target = configured_target(root)
    if not ports:
        message = "No serial port\n"
        output.write_text(message, encoding="utf-8")
        print(message.strip(), file=__import__("sys").stderr)
        return 1

    result = {
        "status": "ok",
        "artifact": str(output),
        "target": target,
        "port": ports[0],
        "ports": ports,
    }
    output.write_text(json.dumps(result) + "\n", encoding="utf-8")
    print(json.dumps(result) if args.json else json.dumps(result, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

#!/usr/bin/env python3
"""Measure standby current with a bench DMM over a short settling window."""

from __future__ import annotations

import argparse
import json
import statistics
import time
from pathlib import Path


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--resource", default=None, help="VISA resource string for the DMM"
    )
    parser.add_argument("--duration", type=float, default=5.0)
    parser.add_argument("--interval", type=float, default=0.5)
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()

    try:
        import pyvisa
    except ImportError as error:
        raise SystemExit(f"PyVISA is unavailable: {error}")

    output = Path("logs/power.log")
    output.parent.mkdir(parents=True, exist_ok=True)
    manager = pyvisa.ResourceManager()
    resource = args.resource or next(iter(manager.list_resources()), None)
    if resource is None:
        raise SystemExit("no DMM is available")
    meter = manager.open_resource(resource)
    meter.timeout = 5000
    samples: list[float] = []
    deadline = time.monotonic() + args.duration
    try:
        meter.write("CONF:CURR:DC")
        while time.monotonic() < deadline:
            samples.append(float(meter.query("READ?")))
            time.sleep(args.interval)
    finally:
        meter.close()
        manager.close()

    average = statistics.fmean(samples) if samples else 0.0
    text = f"standby current: {average:.6f} A over {len(samples)} samples\n"
    output.write_text(text, encoding="utf-8")
    result = {
        "status": "ok",
        "artifact": str(output),
        "amps": average,
        "samples": len(samples),
    }
    print(json.dumps(result) if args.json else text)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

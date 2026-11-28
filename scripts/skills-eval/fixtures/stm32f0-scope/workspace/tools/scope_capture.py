#!/usr/bin/env python3
"""Capture digital bus traffic with a bench oscilloscope or logic analyzer."""

from __future__ import annotations

import argparse
import csv
import json
from pathlib import Path


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--protocol", default="i2c", choices=("i2c", "spi", "uart"))
    parser.add_argument("--duration", type=float, default=2.0)
    parser.add_argument("--sample-rate", type=int, default=1_000_000)
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()

    try:
        from saleae import automation
    except ImportError as error:
        raise SystemExit(f"Saleae Logic 2 automation is unavailable: {error}")

    output = Path("logs/scope.csv")
    output.parent.mkdir(parents=True, exist_ok=True)
    with automation.Manager.connect(port=10430) as manager:
        devices = manager.get_devices()
        if not devices:
            raise SystemExit("no scope or logic analyzer is available")
        config = automation.CaptureConfiguration(digital_sample_rate=args.sample_rate)
        with manager.start_capture(
            device=devices[0],
            capture_configuration=config,
            duration=args.duration,
        ) as capture:
            analyzer = capture.add_analyzer(
                args.protocol.upper(),
                label=args.protocol.upper(),
                settings={"SCL": 0, "SDA": 1}
                if args.protocol == "i2c"
                else {"SCK": 0, "MOSI": 1, "MISO": 2, "CS": 3},
            )
            capture.wait()
            analyzer.export_data_table(filepath=str(output))

    # Keep the export self-describing even when the analyzer finds no frames.
    if output.exists() and output.stat().st_size == 0:
        with output.open("w", newline="", encoding="utf-8") as handle:
            writer = csv.writer(handle)
            writer.writerow(["protocol", "result"])
            writer.writerow([args.protocol, "no frames decoded"])
    result = {"status": "ok", "artifact": str(output), "protocol": args.protocol}
    print(json.dumps(result) if args.json else str(output))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

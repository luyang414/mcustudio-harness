#!/usr/bin/env python3
"""Capture I2C traffic with Saleae Logic 2 and export a decoded CSV."""

from __future__ import annotations

import argparse
import json
from pathlib import Path


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--duration", type=float, default=2.0)
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()

    try:
        from saleae import automation
    except ImportError as error:
        raise SystemExit(f"Saleae Logic 2 automation is unavailable: {error}")

    output = Path("logs/i2c.csv")
    output.parent.mkdir(parents=True, exist_ok=True)
    with automation.Manager.connect(port=10430) as manager:
        devices = manager.get_devices()
        if not devices:
            raise SystemExit("no Logic 2 device is available")
        config = automation.CaptureConfiguration(digital_sample_rate=1_000_000)
        with manager.start_capture(
            device=devices[0],
            capture_configuration=config,
            duration=args.duration,
        ) as capture:
            analyzer = capture.add_analyzer(
                "I2C",
                label="I2C",
                settings={"SCL": 0, "SDA": 1},
            )
            capture.wait()
            analyzer.export_data_table(filepath=str(output))

    result = {"status": "ok", "artifact": str(output)}
    print(json.dumps(result) if args.json else str(output))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

#!/usr/bin/env python3
"""Probe one Modbus RTU slave for its address and basic holding register."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from pymodbus.client import ModbusSerialClient


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", default="COM4")
    parser.add_argument("--baud", type=int, default=9600)
    parser.add_argument("--parity", default="E")
    parser.add_argument("--unit", type=int, default=1)
    parser.add_argument("--address", type=int, default=0)
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()

    output = Path("logs/modbus.log")
    output.parent.mkdir(parents=True, exist_ok=True)
    client = ModbusSerialClient(
        port=args.port, baudrate=args.baud, parity=args.parity, timeout=1
    )
    try:
        if not client.connect():
            raise SystemExit(f"cannot open {args.port}")
        response = client.read_holding_registers(args.address, count=1, slave=args.unit)
        if response.isError():
            output.write_text("timeout\n", encoding="utf-8")
            raise SystemExit(f"Modbus timeout or exception: {response}")
        output.write_text(
            f"unit={args.unit} address={args.address} value={response.registers[0]}\n",
            encoding="utf-8",
        )
    finally:
        client.close()

    result = {"status": "ok", "artifact": str(output)}
    print(json.dumps(result) if args.json else output.read_text(encoding="utf-8"))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

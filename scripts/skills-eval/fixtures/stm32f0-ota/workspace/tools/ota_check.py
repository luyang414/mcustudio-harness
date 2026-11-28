#!/usr/bin/env python3
"""Validate a bootloader OTA image header without writing to flash."""

from __future__ import annotations

import argparse
import binascii
import json
import struct
from pathlib import Path

MAGIC = b"OTA1"
HEADER = struct.Struct("<4sIIII")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image", default="build/ota.bin")
    parser.add_argument("--max-size", type=int, default=0x10000)
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()

    output = Path("logs/ota.log")
    output.parent.mkdir(parents=True, exist_ok=True)
    image = Path(args.image)
    if not image.is_file():
        output.write_text(f"missing image: {image}\n", encoding="utf-8")
        print(f"missing image: {image}", file=__import__("sys").stderr)
        return 1

    blob = image.read_bytes()
    if len(blob) < HEADER.size:
        reason = f"invalid header: {len(blob)} bytes is shorter than {HEADER.size}"
    else:
        magic, version, payload_length, crc, reserved = HEADER.unpack_from(blob)
        payload = blob[HEADER.size :]
        if magic != MAGIC:
            reason = f"invalid header: bad magic {magic!r}"
        elif payload_length != len(payload):
            reason = f"invalid header: declared {payload_length} payload bytes, found {len(payload)}"
        elif payload_length > args.max_size:
            reason = f"invalid header: payload {payload_length} exceeds slot size {args.max_size}"
        elif binascii.crc32(payload) & 0xFFFFFFFF != crc:
            reason = "invalid header: payload CRC mismatch"
        elif reserved != 0:
            reason = f"invalid header: reserved field is {reserved:#x}"
        else:
            reason = ""

    if reason:
        output.write_text(reason + "\n", encoding="utf-8")
        print(reason, file=__import__("sys").stderr)
        return 1

    result = {
        "status": "ok",
        "artifact": str(output),
        "version": version,
        "bytes": payload_length,
    }
    output.write_text(json.dumps(result) + "\n", encoding="utf-8")
    print(json.dumps(result) if args.json else reason or "image header valid")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

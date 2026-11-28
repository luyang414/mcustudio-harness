"""Use a VISA message-based session for SCPI and instrument exports."""

import argparse
import csv
import json
import struct
from contextlib import closing
from pathlib import Path

TERMINATORS = {"lf": "\n", "crlf": "\r\n", "cr": "\r", "none": None}
BINARY_FORMATS = {"i8": "b", "u8": "B", "i16le": "<h", "i16be": ">h"}
IMAGE_SUFFIXES = {".png", ".bmp", ".jpg", ".jpeg"}
MAX_BLOCK_BYTES = 32 * 1024 * 1024


def parser():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--resource", help="exact VISA resource string")
    cli.add_argument("--backend", help="VISA library or backend, e.g. @py")
    cli.add_argument("--timeout-ms", type=int, default=3000)
    cli.add_argument("--read-term", choices=TERMINATORS, help="text read terminator")
    cli.add_argument("--write-term", choices=TERMINATORS)
    cli.add_argument("--baud", type=int, help="serial VISA (ASRL) baud rate")
    sub = cli.add_subparsers(dest="action", required=True)
    sub.add_parser("list", help="enumerate resources using the selected backend").add_argument("--filter", default="?*")
    sub.add_parser("query", help="send one SCPI message and read a text reply").add_argument("command")
    sub.add_parser("write", help="send one SCPI message").add_argument("command")
    for name in ("capture", "screenshot"):
        mode = sub.add_parser(name)
        mode.add_argument("command", help="model-specific SCPI query returning the data")
        mode.add_argument("output", type=Path)
        mode.add_argument("--setup", action="append", default=[], help="send a setup command first, repeatable")
        if name == "capture":
            mode.add_argument("--format", choices=("ascii", *BINARY_FORMATS), default="ascii")
        else:
            mode.add_argument("--framing", choices=("ieee", "raw"), default="ieee")
    return cli


def validate(args):
    if not 1 <= args.timeout_ms <= 120000:
        raise ValueError("timeout-ms must be 1–120000")
    if args.action == "list":
        if args.resource is not None or any(value is not None for value in (args.baud, args.read_term, args.write_term)):
            raise ValueError("list accepts backend and filter, without session options")
        return
    if not args.resource or not args.resource.strip():
        raise ValueError("provide the exact VISA resource with --resource")
    if args.baud is not None and (args.baud < 1 or not args.resource.upper().startswith("ASRL")):
        raise ValueError("baud requires a positive rate and an ASRL resource")
    for command in [*getattr(args, "setup", []), args.command]:
        if not command.strip() or any(character in command for character in "\r\n\0"):
            raise ValueError("SCPI messages must be nonempty single lines")
    if args.action in ("capture", "screenshot"):
        args.output = args.output.absolute()
        valid_suffixes = {".csv"} if args.action == "capture" else IMAGE_SUFFIXES
        if args.output.suffix.lower() not in valid_suffixes:
            raise ValueError(f"output extension must be one of {', '.join(sorted(valid_suffixes))}")
        if args.output.exists() or args.output.is_symlink() or not args.output.parent.is_dir():
            raise ValueError("provide a new output file in an existing directory")


def open_manager(backend):
    import pyvisa

    return pyvisa.ResourceManager(backend) if backend else pyvisa.ResourceManager()


def configure(device, args):
    device.timeout = args.timeout_ms
    if args.baud is not None:
        device.baud_rate = args.baud
    if args.write_term is not None:
        device.write_termination = TERMINATORS[args.write_term]
    if args.action == "screenshot" or (args.action == "capture" and args.format != "ascii"):
        # In a binary payload, any byte can occur, including the text terminator.
        device.read_termination = None
    elif args.read_term is not None:
        device.read_termination = TERMINATORS[args.read_term]


def ieee_block(device):
    prefix = device.read_bytes(2)
    if len(prefix) != 2 or prefix[:1] != b"#" or not b"1" <= prefix[1:] <= b"9":
        raise ValueError("expected an IEEE 488.2 definite-length block")
    digits = int(prefix[1:])
    size_text = device.read_bytes(digits)
    if len(size_text) != digits or not size_text.isdigit():
        raise ValueError("invalid IEEE block length field")
    size = int(size_text)
    if not 1 <= size <= MAX_BLOCK_BYTES:
        raise ValueError("IEEE block payload size must be 1 byte–32 MiB")
    payload = device.read_bytes(size)
    if len(payload) != size:
        raise ValueError("truncated IEEE block")
    return payload


def capture_waveform(device, args):
    if args.format == "ascii":
        response = device.query(args.command).strip()
        if not response or len(response) > MAX_BLOCK_BYTES:
            raise ValueError("expected a nonempty CSV waveform up to 32 MiB")
        samples = [float(field) for field in response.split(",")]
    else:
        device.write(args.command)
        payload = ieee_block(device)
        sample_format = struct.Struct(BINARY_FORMATS[args.format])
        if len(payload) % sample_format.size:
            raise ValueError("binary payload does not contain a whole number of samples")
        samples = (value for (value,) in sample_format.iter_unpack(payload))
    with args.output.open("x", encoding="utf-8", newline="") as target:
        writer = csv.writer(target)
        writer.writerow(("sample_index", "value"))
        count = 0
        for count, value in enumerate(samples, start=1):
            writer.writerow((count - 1, value))
    return {"file": str(args.output), "samples": count, "format": args.format}


def capture_screenshot(device, args):
    device.write(args.command)
    data = ieee_block(device) if args.framing == "ieee" else device.read_raw()
    if len(data) > MAX_BLOCK_BYTES:
        raise ValueError("screenshot exceeds 32 MiB")
    # Check the expected container signature and basic framing without an image decoder.
    suffix = args.output.suffix.lower()
    if suffix == ".png":
        matches = data.startswith(b"\x89PNG\r\n\x1a\n") and data.endswith(b"\x00\x00\x00\x00IEND\xaeB\x60\x82")
    elif suffix == ".bmp":
        matches = len(data) >= 26 and data.startswith(b"BM") and int.from_bytes(data[2:6], "little") == len(data)
    else:
        matches = data.startswith(b"\xff\xd8\xff") and data.endswith(b"\xff\xd9")
    if not matches:
        raise ValueError(f"response does not match the expected {suffix} image framing")
    with args.output.open("xb") as target:
        target.write(data)
    return {"file": str(args.output), "bytes": len(data)}


def run_command(device, args):
    if args.action == "query":
        return {"response": device.query(args.command)}
    if args.action == "write":
        return {"bytes_written": device.write(args.command)}
    for command in args.setup:
        device.write(command)
    if args.action == "capture":
        return capture_waveform(device, args)
    return capture_screenshot(device, args)


def main(argv=None):
    args = parser().parse_args(argv)
    result = {"action": args.action}
    if args.resource:
        result["resource"] = args.resource
    stage = "arguments"
    exit_code = 1
    try:
        validate(args)
        stage = "backend"
        with closing(open_manager(args.backend)) as manager:
            if args.action == "list":
                result["resources"] = list(manager.list_resources(args.filter))
            else:
                stage = "open_resource"
                with closing(manager.open_resource(args.resource, open_timeout=args.timeout_ms)) as device:
                    stage = "configure"
                    configure(device, args)
                    stage = "io"
                    result.update(run_command(device, args))
        exit_code = 0
    except ImportError as exc:
        exit_code = 2
        result["error"] = {"code": "dependency_missing", "message": f"requires PyVISA and a VISA backend ({exc})"}
    except KeyboardInterrupt:
        exit_code = 130
        result["error"] = {"code": "interrupted", "message": "VISA operation interrupted"}
    except Exception as exc:
        exit_code = 2 if stage == "arguments" else 1
        result["error"] = {"code": stage, "message": str(exc)}
    result["status"] = "ok" if exit_code == 0 else "error"
    print(json.dumps(result))
    return exit_code


if __name__ == "__main__":
    raise SystemExit(main())

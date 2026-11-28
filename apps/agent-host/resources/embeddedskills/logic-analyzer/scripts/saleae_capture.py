"""Record digital channels and export decoder tables through a local Logic 2 server."""

import argparse
import json
import re
from collections import Counter
from contextlib import closing
from dataclasses import dataclass
from pathlib import Path

# The right-hand names match the built-in analyzers in Logic 2.
ANALYZERS = {
    "i2c": ("I2C", {"scl": "SCL", "sda": "SDA"}, {"scl", "sda"}, None),
    "spi": (
        "SPI",
        {"clk": "Clock", "mosi": "MOSI", "miso": "MISO", "cs": "Enable"},
        {"clk"},
        None,
    ),
    "uart": ("Async Serial", {"rx": "Input Channel"}, {"rx"}, 115200),
    "can": ("CAN", {"rx": "CAN"}, {"rx"}, 500000),
}
RADIX = {"hex": "HEXADECIMAL", "dec": "DECIMAL", "bin": "BINARY", "ascii": "ASCII"}
SPI_CLOCK = (
    "Clock is Low when inactive (CPOL = 0)",
    "Clock is High when inactive (CPOL = 1)",
)
SPI_PHASE = (
    "Data is Valid on Clock Leading Edge (CPHA = 0)",
    "Data is Valid on Clock Trailing Edge (CPHA = 1)",
)


@dataclass
class Decoder:
    protocol: str
    native_name: str
    settings: dict


def parser():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument(
        "--port", type=int, default=10430, help="local Logic 2 automation port"
    )
    cli.add_argument(
        "--include-simulation",
        action="store_true",
        help="allow selecting a Logic 2 simulated device",
    )
    sub = cli.add_subparsers(dest="action", required=True)
    sub.add_parser("devices", help="list devices reported by the local Logic 2 server")
    capture = sub.add_parser(
        "capture", help="record digital channels and export CSV files"
    )
    capture.add_argument("--device", required=True, help="exact ID from devices")
    capture.add_argument(
        "--channels", required=True, help="digital channels, e.g. 0-3,6"
    )
    capture.add_argument(
        "--sample-rate", required=True, type=int, help="digital samples per second"
    )
    capture.add_argument(
        "--duration",
        required=True,
        type=float,
        help="timed capture duration in seconds",
    )
    capture.add_argument(
        "--output-dir",
        required=True,
        type=Path,
        help="new directory for exported files",
    )
    capture.add_argument(
        "--decode", action="append", default=[], help="repeatable, e.g. i2c:scl=0,sda=1"
    )
    capture.add_argument("--radix", choices=RADIX, default="hex")
    capture.add_argument(
        "--save-sal", action="store_true", help="also save the native Logic 2 capture"
    )
    return cli


def parse_channels(spec):
    selected = set()
    for segment in spec.split(","):
        match = re.fullmatch(r"([0-9]{1,2})(?:-([0-9]{1,2}))?", segment.strip())
        if not match:
            raise ValueError(f"invalid channel or range: {segment}")
        start = int(match[1])
        end = start if match[2] is None else int(match[2])
        if not 0 <= start <= end <= 15:
            raise ValueError("channels must be within 0–15")
        for channel in range(start, end + 1):
            if channel in selected:
                raise ValueError(f"duplicate capture channel: {channel}")
            selected.add(channel)
    return sorted(selected)


def parse_decoder(spec, channels):
    protocol, separator, options = spec.partition(":")
    protocol = protocol.lower().strip()
    if not separator or protocol not in ANALYZERS:
        raise ValueError(
            "decoder requires protocol:setting=value with i2c, spi, uart or can"
        )
    native, mapping, required, default_baud = ANALYZERS[protocol]
    allowed = set(mapping)
    if default_baud is not None:
        allowed.add("baud")
    if protocol == "spi":
        allowed.add("mode")
    values = {}
    for parameter in options.split(","):
        key, equals, value = parameter.strip().partition("=")
        if (
            not equals
            or key not in allowed
            or key in values
            or not re.fullmatch(r"[0-9]{1,9}", value)
        ):
            raise ValueError(f"invalid or duplicate {protocol} parameter: {parameter}")
        values[key] = int(value)
    if not required <= values.keys():
        raise ValueError(f"{protocol} requires {', '.join(sorted(required))}")
    if protocol == "spi" and not {"mosi", "miso"} & values.keys():
        raise ValueError("spi requires mosi, miso, or both")
    settings = {
        native_key: values[key] for key, native_key in mapping.items() if key in values
    }
    wires = list(settings.values())
    if len(set(wires)) != len(wires) or not set(wires) <= set(channels):
        raise ValueError(
            f"{protocol} must use distinct channels enabled in this capture"
        )
    if "mode" in values:
        mode = values["mode"]
        if not 0 <= mode <= 3:
            raise ValueError("spi mode must be 0–3")
        settings["Clock State"] = SPI_CLOCK[mode // 2]
        settings["Clock Phase"] = SPI_PHASE[mode % 2]
    if default_baud is not None:
        baud = values.get("baud", default_baud)
        if baud <= 0:
            raise ValueError(f"{protocol} baud must be positive")
        settings["Bit Rate (Bits/s)"] = baud
    return Decoder(protocol, native, settings)


def validate(args):
    if not 1 <= args.port <= 65535:
        raise ValueError("port must be 1–65535")
    if args.action == "devices":
        return
    if (
        not args.device.strip()
        or not 1 <= args.sample_rate <= 500_000_000
        or not 0.01 <= args.duration <= 120
    ):
        raise ValueError(
            "provide a device, sample rate in 1–500M samples/s, and duration in 0.01–120 s"
        )
    args.channels = parse_channels(args.channels)
    args.decode = [parse_decoder(spec, args.channels) for spec in args.decode]
    args.output_dir = args.output_dir.absolute()
    if (
        args.output_dir.exists()
        or args.output_dir.is_symlink()
        or not args.output_dir.parent.is_dir()
    ):
        raise ValueError("provide a new output directory under an existing parent")


def load_api():
    from saleae import automation

    return automation


def device_record(device):
    device_type = device.device_type
    return {
        "id": device.device_id,
        "type": getattr(device_type, "name", str(device_type)),
        "simulation": device.is_simulation,
    }


def record_file(result, key, path):
    if not path.is_file() or not path.stat().st_size:
        raise OSError(f"Logic 2 did not produce {path.name}")
    result["files"][key] = str(path)


def export_decoded(capture, api, args, result):
    instances = Counter()
    exported = []
    for decoder in args.decode:
        instances[decoder.protocol] += 1
        index = instances[decoder.protocol]
        label = decoder.protocol if index == 1 else f"{decoder.protocol}-{index}"
        path = args.output_dir / f"{label}.csv"
        try:
            handle = capture.add_analyzer(
                decoder.native_name, label=label, settings=decoder.settings
            )
            radix = getattr(api.RadixType, RADIX[args.radix])
            config = api.DataTableExportConfiguration(analyzer=handle, radix=radix)
            capture.export_data_table(str(path), analyzers=[config])
            record_file(result, label, path)
            exported.append(
                {
                    "analyzer": label,
                    "name": decoder.native_name,
                    "settings": decoder.settings,
                }
            )
        except Exception as exc:
            result["decoder_errors"].append(
                {
                    "analyzer": label,
                    "name": decoder.native_name,
                    "settings": decoder.settings,
                    "message": str(exc),
                }
            )
    result["decoders"] = exported


def record(manager, api, args, result):
    device_config = api.LogicDeviceConfiguration(
        enabled_digital_channels=args.channels, digital_sample_rate=args.sample_rate
    )
    timing = api.CaptureConfiguration(
        capture_mode=api.TimedCaptureMode(duration_seconds=args.duration)
    )
    args.output_dir.mkdir()
    result.update(output_dir=str(args.output_dir), files={}, decoder_errors=[])
    with closing(
        manager.start_capture(
            device_id=args.device,
            device_configuration=device_config,
            capture_configuration=timing,
        )
    ) as capture:
        capture.wait()
        capture.export_raw_data_csv(
            str(args.output_dir), digital_channels=args.channels
        )
        record_file(result, "raw", args.output_dir / "digital.csv")
        export_decoded(capture, api, args, result)
        if args.save_sal:
            path = args.output_dir / "capture.sal"
            capture.save_capture(str(path))
            record_file(result, "capture", path)


def main(argv=None):
    args = parser().parse_args(argv)
    result = {"action": args.action, "automation_port": args.port}
    stage = "arguments"
    exit_code = 1
    try:
        validate(args)
        stage = "connect"
        api = load_api()
        manager = api.Manager.connect(
            address="127.0.0.1", port=args.port, connect_timeout_seconds=5
        )
        with closing(manager):
            stage = "devices"
            devices = manager.get_devices(
                include_simulation_devices=args.include_simulation
            )
            if args.action == "devices":
                result["devices"] = [device_record(device) for device in devices]
            else:
                device = next(
                    (device for device in devices if device.device_id == args.device),
                    None,
                )
                if device is None:
                    raise ValueError(
                        f"device {args.device!r} was not listed by the local Logic 2 server"
                    )
                result.update(
                    device=device_record(device),
                    channels=args.channels,
                    sample_rate=args.sample_rate,
                    duration=args.duration,
                )
                stage = "capture"
                record(manager, api, args, result)
        exit_code = 1 if result.get("decoder_errors") else 0
    except ImportError as exc:
        exit_code = 2
        result["error"] = {
            "code": "dependency_missing",
            "message": f"requires logic2-automation and Logic 2 ({exc})",
        }
    except KeyboardInterrupt:
        exit_code = 130
        result["error"] = {"code": "interrupted", "message": "capture interrupted"}
    except Exception as exc:
        exit_code = 2 if stage == "arguments" else 1
        result["error"] = {"code": stage, "message": str(exc)}
    result["status"] = (
        "ok" if exit_code == 0 else ("partial" if result.get("files") else "error")
    )
    print(json.dumps(result))
    return exit_code


if __name__ == "__main__":
    raise SystemExit(main())

"""Probe a bounded list of Classical CAN identifiers with remote frames."""

import math
import time

from can_runtime import ArgumentParser, make_result, open_can_bus, output_json


def scan_remote_frames(bus, make_message, ids, *, extended, dlc, timeout):
    replies = []
    for arbitration_id in ids:
        request = make_message(
            arbitration_id=arbitration_id,
            is_extended_id=extended,
            is_remote_frame=True,
            dlc=dlc,
            check=True,
        )
        bus.send(request, timeout=timeout)
        deadline = time.monotonic() + timeout
        while (remaining := deadline - time.monotonic()) > 0:
            frame = bus.recv(timeout=remaining)
            if frame is None:
                break
            if (
                frame.is_rx
                and not (frame.is_remote_frame or frame.is_error_frame or frame.is_fd)
                and frame.arbitration_id == arbitration_id
                and frame.is_extended_id == extended
                and frame.dlc == dlc
            ):
                replies.append({"id": f"0x{arbitration_id:X}", "data_hex": bytes(frame.data).hex()})
                break
    return replies


def main():
    parser = ArgumentParser(description="在已知的 Classical CAN 通道发 RTR 并收集匹配帧")
    parser.add_argument("--interface", required=True)
    parser.add_argument("--channel", required=True)
    parser.add_argument("--bitrate", type=int, required=True)
    parser.add_argument("--start", type=lambda value: int(value, 0), required=True)
    parser.add_argument("--end", type=lambda value: int(value, 0), required=True)
    parser.add_argument("--extended", action="store_true")
    parser.add_argument("--dlc", type=int, choices=range(9), required=True)
    parser.add_argument("--timeout", type=float, default=0.1, help="每个 ID 的收帧窗口（秒）")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()

    max_id = 0x1FFFFFFF if args.extended else 0x7FF
    if not 0 <= args.start <= args.end <= max_id or args.end - args.start >= 32:
        parser.error("ID 范围须按升序且最多包含 32 个有效标识符")
    if not math.isfinite(args.timeout) or not 0 < args.timeout <= 1:
        parser.error("每个 ID 的等待时间须大于 0 且不超过 1 秒")
    if args.bitrate <= 0:
        parser.error("波特率须大于 0")

    try:
        import can
    except ImportError:
        message = "缺少 python-can，请在工作环境安装"
        output_json(make_result(False, "remote-scan", message, error={"code": "import_error"}))
        return 1

    try:
        with open_can_bus({
            "interface": args.interface,
            "channel": args.channel,
            "bitrate": args.bitrate,
        }) as bus:
            replies = scan_remote_frames(
                bus, can.Message, range(args.start, args.end + 1),
                extended=args.extended, dlc=args.dlc, timeout=args.timeout,
            )
    except (can.CanError, OSError, ValueError, NotImplementedError) as exc:
        output_json(make_result(False, "remote-scan", str(exc), error={"code": "bus_error"}))
        return 1

    output_json(make_result(True, "remote-scan", f"收到 {len(replies)} 个匹配数据帧", {
        "interface": args.interface,
        "channel": args.channel,
        "requested": args.end - args.start + 1,
        "matching_frames": replies,
    }))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

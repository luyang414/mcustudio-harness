"""pyOCD GDB Server 与一次 GDB 调试会话。

通过 pyOCD 的 CMSIS-DAP 连接运行 ``gdbserver``，再用 arm-none-eabi-gdb 在同一个
命令中完成断点、寄存器、变量或崩溃现场采集，并返回结构化 JSON。
"""

from __future__ import annotations

import argparse
import json
import shutil
import socket
import subprocess
import sys
import threading
import time
from pathlib import Path

from pyocd_gdb_common import build_gdb_commands, parse_gdb_output, run_gdb_commands


GDB_ACTIONS = [
    "run",
    "backtrace",
    "locals",
    "break",
    "continue",
    "next",
    "step",
    "finish",
    "until",
    "frame",
    "print",
    "watch",
    "disassemble",
    "threads",
    "crash-report",
]


def result(
    action: str,
    status: str,
    summary: str,
    *,
    details: dict | None = None,
    artifacts: dict | None = None,
    error: dict | None = None,
) -> dict:
    payload: dict = {"status": status, "action": action, "summary": summary}
    if details:
        payload["details"] = details
    if artifacts:
        payload["artifacts"] = artifacts
    if error:
        payload["error"] = error
    return payload


def emit(payload: dict, as_json: bool) -> None:
    if as_json:
        if hasattr(sys.stdout, "reconfigure"):
            sys.stdout.reconfigure(encoding="utf-8")
        print(json.dumps(payload, ensure_ascii=False, indent=2))
    elif payload["status"] == "ok":
        print(f"[{payload['action']}] {payload['summary']}")
        output = (payload.get("details") or {}).get("output")
        if output:
            print(output)
    else:
        print(
            f"[{payload['action']}] 失败：{(payload.get('error') or {}).get('message', payload['summary'])}",
            file=sys.stderr,
        )


def free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def start_gdbserver(
    pyocd: list[str],
    pack: str,
    target: str,
    probe: str | None,
    frequency: str | None,
    port: int,
    elf: str | None,
) -> subprocess.Popen:
    command = [*pyocd, "gdbserver", "--pack", pack, "-t", target, "-p", str(port)]
    if probe:
        command.extend(["-u", probe])
    if frequency:
        command.extend(["-f", frequency])
    if elf:
        command.extend(["--elf", elf])
    creationflags = (
        getattr(subprocess, "CREATE_NO_WINDOW", 0) if sys.platform == "win32" else 0
    )
    return subprocess.Popen(
        command,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        errors="replace",
        creationflags=creationflags,
    )


def wait_ready(
    server: subprocess.Popen, port: int, timeout: float = 20.0
) -> tuple[bool, list[str]]:
    lines: list[str] = []
    ready = threading.Event()

    def reader() -> None:
        if server.stderr is None:
            return
        for line in server.stderr:
            lines.append(line.rstrip())
            if "listening on port" in line.casefold():
                ready.set()

    threading.Thread(target=reader, daemon=True).start()
    if ready.wait(timeout):
        return True, []
    if server.poll() is not None:
        return False, lines[-8:]
    return False, ["pyOCD GDB Server 未在限定时间内监听端口", *lines[-8:]]


def stop_server(server: subprocess.Popen | None) -> None:
    if server is None or server.poll() is not None:
        return
    try:
        server.terminate()
        server.wait(timeout=5)
    except (subprocess.TimeoutExpired, OSError):
        server.kill()


def resolve_pack(pack: str | None, elf: str | None) -> Path | None:
    if pack:
        candidate = Path(pack).expanduser()
        if candidate.is_file():
            return candidate.resolve()
        start = Path(elf).resolve().parent if elf else Path.cwd().resolve()
        for root in (start, *start.parents):
            nested = root / candidate
            if nested.is_file():
                return nested.resolve()
        return None
    start = Path(elf).resolve().parent if elf else Path.cwd().resolve()
    for root in (start, *start.parents):
        packs = sorted((root / "Packs" / "MDK").glob("*.pack"))
        if packs:
            return packs[0].resolve()
    return None


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="pyOCD GDB 调试（一次命令完成采集）")
    parser.add_argument("action", choices=GDB_ACTIONS)
    parser.add_argument(
        "--pack", help="CMSIS DFP .pack 路径；省略时从 ELF/工程上级 Packs/MDK 查找"
    )
    parser.add_argument("--target", required=True, help="pyOCD target，例如 PY32F072xB")
    parser.add_argument("--probe", help="探针唯一 ID（pyOCD -u）")
    parser.add_argument("--frequency", help="SWD 频率（pyOCD -f）")
    parser.add_argument(
        "--gdb-port", type=int, default=None, help="GDB 端口；默认自动选择"
    )
    parser.add_argument("--gdb-exe", help="arm-none-eabi-gdb 路径")
    parser.add_argument("--elf", help="ELF/AXF 调试符号文件")
    parser.add_argument("--commands", nargs="+", help="run 动作的 GDB 命令")
    parser.add_argument(
        "--expr", help="break/frame/print/watch/until/disassemble 的表达式"
    )
    parser.add_argument(
        "--pyocd-exe", help="pyocd 可执行文件；缺省使用 python -m pyocd"
    )
    parser.add_argument("--timeout", type=float, default=30.0, help="GDB 命令超时秒数")
    parser.add_argument("--json", action="store_true", dest="as_json")
    args = parser.parse_args(argv)

    elf = str(Path(args.elf).expanduser().resolve()) if args.elf else None
    resolved_pack = resolve_pack(args.pack, elf)
    pack = str(resolved_pack) if resolved_pack is not None else None
    gdb = (
        args.gdb_exe
        or shutil.which("arm-none-eabi-gdb")
        or shutil.which("gdb-multiarch")
    )
    pyocd = [args.pyocd_exe] if args.pyocd_exe else [sys.executable, "-m", "pyocd"]
    if pack is None:
        emit(
            result(
                args.action,
                "error",
                "CMSIS Pack 不存在",
                error={
                    "code": "pack_not_found",
                    "message": args.pack or "未在 ELF/工程上级找到 Packs/MDK/*.pack",
                },
            ),
            args.as_json,
        )
        return 1
    if elf is not None and not Path(elf).is_file():
        emit(
            result(
                args.action,
                "error",
                "ELF/AXF 不存在",
                error={"code": "elf_not_found", "message": elf},
            ),
            args.as_json,
        )
        return 1
    if not gdb:
        emit(
            result(
                args.action,
                "error",
                "未找到 arm-none-eabi-gdb",
                error={
                    "code": "gdb_not_found",
                    "message": "安装 ARM GNU Toolchain 或传 --gdb-exe",
                },
            ),
            args.as_json,
        )
        return 1
    try:
        commands = (
            list(args.commands or [])
            if args.action == "run"
            else build_gdb_commands(args.action, args.expr)
        )
    except ValueError as exc:
        emit(
            result(
                args.action,
                "error",
                str(exc),
                error={"code": "invalid_arguments", "message": str(exc)},
            ),
            args.as_json,
        )
        return 1
    if not commands:
        emit(
            result(
                args.action,
                "error",
                "GDB 命令为空",
                error={"code": "invalid_arguments", "message": "run 需要 --commands"},
            ),
            args.as_json,
        )
        return 1

    port = args.gdb_port or free_port()
    server: subprocess.Popen | None = None
    try:
        server = start_gdbserver(
            pyocd, pack, args.target, args.probe, args.frequency, port, elf
        )
        ready, errors = wait_ready(server, port)
        if not ready:
            emit(
                result(
                    args.action,
                    "error",
                    "pyOCD GDB Server 启动失败",
                    details={"gdb_port": port, "errors": errors},
                    error={"code": "gdbserver_failed", "message": "; ".join(errors)},
                ),
                args.as_json,
            )
            return 1
        gdb_result = run_gdb_commands(
            gdb, elf or "", f"localhost:{port}", commands, timeout=int(args.timeout)
        )
        if gdb_result.get("status") != "ok":
            emit(
                result(
                    args.action,
                    "error",
                    "GDB 执行失败",
                    details={
                        "gdb_port": port,
                        "commands": commands,
                        "stderr": gdb_result.get("stderr", ""),
                    },
                    error={
                        "code": "gdb_error",
                        "message": gdb_result.get("error")
                        or gdb_result.get("stderr", "GDB 执行失败"),
                    },
                ),
                args.as_json,
            )
            return 1
        parsed = parse_gdb_output(
            "\n".join(
                part
                for part in (gdb_result.get("stdout", ""), gdb_result.get("stderr", ""))
                if part
            ),
            args.action,
        )
        emit(
            result(
                args.action,
                "ok",
                f"GDB {args.action} 完成",
                details={
                    "gdb_port": port,
                    "commands": commands,
                    "returncode": gdb_result.get("returncode", 0),
                    **{key: value for key, value in parsed.items() if key != "output"},
                    "output": parsed.get("output", ""),
                },
                artifacts={"debug_file": elf} if elf else None,
            ),
            args.as_json,
        )
        return 0
    except OSError as exc:
        emit(
            result(
                args.action,
                "error",
                "无法启动 pyOCD GDB Server",
                error={"code": "exec_error", "message": str(exc)},
            ),
            args.as_json,
        )
        return 1
    finally:
        stop_server(server)


if __name__ == "__main__":
    raise SystemExit(main())

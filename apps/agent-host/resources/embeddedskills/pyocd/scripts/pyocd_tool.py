#!/usr/bin/env python3
"""pyOCD 包装：CMSIS-DAP/DAPLink 的探针枚举、烧录、复位与擦除。

依赖 pyocd（`python -m pyocd`）。目标与 Flash 算法由 CMSIS Pack 提供。
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import subprocess
import sys
import tempfile
from pathlib import Path


def result(
    action: str,
    status: str,
    summary: str,
    *,
    details: dict | None = None,
    error: dict | None = None,
) -> dict:
    payload: dict = {"status": status, "action": action, "summary": summary}
    if details is not None:
        payload["details"] = details
    if error is not None:
        payload["error"] = error
    return payload


def parse_counts(text: str) -> dict:
    counts: dict[str, int] = {}
    for key, pattern in (
        ("programmed", r"programmed\s+(\d+)\s+bytes"),
        ("identical", r"identical\s+(\d+)\s+bytes"),
        ("erased", r"Erased\s+(\d+)\s+bytes"),
    ):
        match = re.search(pattern, text, re.IGNORECASE)
        if match:
            counts[key] = int(match.group(1))
    return counts


def split_probes(text: str) -> list[dict[str, str]]:
    probes: list[dict[str, str]] = []
    for line in text.splitlines():
        match = re.search(r"\b([0-9A-Fa-f]{16,})\b", line)
        if match:
            probes.append({"uniqueId": match.group(1), "line": line.strip()})
    return probes


def resolve_pack(pack: str | None, image: str | None) -> Path | None:
    """Resolve an explicit Pack, or discover `<sdk>/Packs/MDK/*.pack` above the image/project."""
    if pack:
        candidate = Path(pack).expanduser()
        if candidate.is_file():
            return candidate.resolve()
        start = Path(image).resolve().parent if image else Path.cwd().resolve()
        for root in (start, *start.parents):
            nested = root / candidate
            if nested.is_file():
                return nested.resolve()
        return None
    start = Path(image).resolve().parent if image else Path.cwd().resolve()
    for root in (start, *start.parents):
        packs = sorted((root / "Packs" / "MDK").glob("*.pack"))
        if packs:
            return packs[0].resolve()
    return None


def command_for(args: argparse.Namespace) -> list[str]:
    base = [args.exe] if args.exe else [sys.executable, "-m", "pyocd"]
    if args.action == "list":
        return base + ["list", "-p"]
    common: list[str] = []
    if args.pack:
        common += ["--pack", args.pack]
    if args.target:
        common += ["-t", args.target]
    if args.probe:
        common += ["-u", args.probe]
    if args.frequency is not None:
        common += ["-f", str(args.frequency)]
    if args.action == "flash":
        command = base + ["flash", *common]
        if args.erase_mode != "auto":
            command += ["-e", args.erase_mode]
        if args.no_reset:
            command.append("--no-reset")
        return command + [args.file]
    if args.action == "reset":
        return base + ["reset", *common]
    if args.action == "erase":
        command = base + ["erase", *common]
        if args.mass:
            command.append("--mass")
        return command
    raise ValueError(f"未知动作: {args.action}")


def validate(args: argparse.Namespace) -> dict | None:
    if args.action in {"flash", "reset", "erase"} and not args.target:
        return {
            "code": "invalid_arguments",
            "message": f"{args.action} 需要 --target（工程声明的芯片型号）",
        }
    if args.action == "flash":
        if not args.file:
            return {
                "code": "invalid_arguments",
                "message": "flash 需要 --file（hex/bin/elf 路径）",
            }
        file_path = Path(args.file)
        if not file_path.is_file():
            return {"code": "file_not_found", "message": f"镜像不存在: {file_path}"}
    if args.pack and not Path(args.pack).is_file():
        return {"code": "pack_not_found", "message": f"CMSIS Pack 不存在: {args.pack}"}
    return None


def execute(
    command: list[str], timeout: float
) -> tuple[subprocess.CompletedProcess | None, dict | None]:
    try:
        return subprocess.run(
            command,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
        ), None
    except FileNotFoundError:
        return None, {
            "code": "pyocd_not_found",
            "message": "未找到 pyocd；请先安装 pyocd 或传入 --exe",
        }
    except subprocess.TimeoutExpired:
        return None, {"code": "timeout", "message": f"pyOCD 执行超过 {timeout:g}s"}
    except Exception as exc:  # noqa: BLE001 - 保留原始异常信息
        return None, {"code": "exec_error", "message": str(exc)}


def execute_flash(command: list[str], args: argparse.Namespace):
    """Hash the same isolated input passed to the built-in pyOCD backend."""
    source = Path(args.file)
    if not args.as_json or args.exe or not args.probe or source.suffix.lower() != ".hex":
        process, failure = execute(command, args.timeout)
        return process, failure, None
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as directory:
        snapshot = Path(directory) / source.name
        with source.open("rb") as stream:
            content = stream.read(64 * 1024 * 1024 + 1)
        if not 0 < len(content) <= 64 * 1024 * 1024:
            return None, {"code": "invalid_image_size", "message": "HEX 镜像大小超出证据采集范围"}, None
        snapshot.write_bytes(content)
        process, failure = execute([*command[:-1], str(snapshot)], args.timeout)
        identity = {"path": str(source.resolve()), "sha256": hashlib.sha256(content).hexdigest(),
                    "target": args.target, "probe": args.probe}
        return process, failure, identity


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="pyOCD 基础操作包装")
    parser.add_argument("action", choices=["list", "flash", "reset", "erase"])
    parser.add_argument(
        "--exe", default=None, help="pyocd 可执行文件；缺省使用 python -m pyocd"
    )
    parser.add_argument("--pack", default=None, help="CMSIS Pack（.pack）路径")
    parser.add_argument("--target", default=None, help="CMSIS target，例如 PY32F072xB")
    parser.add_argument("--probe", default=None, help="探针唯一 ID（pyocd -u）")
    parser.add_argument("--frequency", type=int, default=None, help="SWD/JTAG 频率 Hz")
    parser.add_argument("--file", default=None, help="flash 的镜像文件")
    parser.add_argument(
        "--erase-mode", choices=["auto", "chip", "sector"], default="auto"
    )
    parser.add_argument("--mass", action="store_true", help="erase 时整片擦除")
    parser.add_argument("--no-reset", action="store_true", help="flash 后不复位")
    parser.add_argument("--timeout", type=float, default=180.0)
    parser.add_argument("--json", action="store_true", dest="as_json")
    args = parser.parse_args(argv)

    resolved_pack = resolve_pack(args.pack, args.file)
    if args.pack and resolved_pack is None:
        payload = result(
            args.action,
            "error",
            f"CMSIS Pack 不存在: {args.pack}",
            error={
                "code": "pack_not_found",
                "message": f"CMSIS Pack 不存在: {args.pack}",
            },
        )
        if args.as_json:
            print(json.dumps(payload, ensure_ascii=False))
        else:
            print(f"错误: {payload['error']['message']}", file=sys.stderr)
        return 1
    args.pack = str(resolved_pack) if resolved_pack is not None else None

    invalid = validate(args)
    if invalid is not None:
        payload = result(args.action, "error", invalid["message"], error=invalid)
        if args.as_json:
            print(json.dumps(payload, ensure_ascii=False))
        else:
            print(f"错误: {invalid['message']}", file=sys.stderr)
        return 1

    command = command_for(args)
    identity = None
    try:
        if args.action == "flash":
            process, failure, identity = execute_flash(command, args)
        else:
            process, failure = execute(command, args.timeout)
    except OSError as error:
        process, failure = None, {"code": "image_snapshot_failed", "message": str(error)}
    if failure is not None:
        payload = result(
            args.action,
            "error",
            failure["message"],
            error=failure,
            details={"command": command},
        )
        if args.as_json:
            print(json.dumps(payload, ensure_ascii=False))
        else:
            print(f"错误: {failure['message']}", file=sys.stderr)
        return 1

    assert process is not None
    output = "\n".join(
        part for part in (process.stdout, process.stderr) if part
    ).strip()
    counts = parse_counts(output)
    if args.action == "list":
        probes = split_probes(output)
        summary = (
            f"检测到 {len(probes)} 个 CMSIS-DAP 探针"
            if probes
            else "未检测到 CMSIS-DAP 探针"
        )
        payload = result(
            args.action, "ok", summary, details={"probes": probes, "output": output}
        )
    elif process.returncode != 0:
        last = next(
            (line for line in reversed(output.splitlines()) if line.strip()), ""
        )
        payload = result(
            args.action,
            "error",
            last or f"pyOCD {args.action} 失败",
            details={
                "returncode": process.returncode,
                "output": output,
                "command": command,
            },
            error={
                "code": "nonzero_exit",
                "message": last or f"pyOCD {args.action} 失败",
            },
        )
    else:
        if args.action == "flash":
            written = counts.get("programmed", 0)
            same = counts.get("identical", 0)
            summary = (
                f"已烧录 {written} 字节"
                if written
                else f"镜像一致（{same} 字节未改写）"
                if same
                else "pyOCD flash 完成，未解析到写入统计"
            )
        elif args.action == "erase":
            summary = f"已擦除 {counts.get('erased', 0)} 字节"
        else:
            summary = "pyOCD reset 完成"
        payload = result(
            args.action,
            "ok",
            summary,
            details={
                "returncode": process.returncode,
                "output": output,
                "command": command,
                **counts,
                **({"dispatchedHex": identity} if identity is not None else {}),
            },
        )

    if args.as_json:
        print(json.dumps(payload, ensure_ascii=False))
    else:
        print(payload["summary"])
    return 0 if payload["status"] == "ok" else 1


if __name__ == "__main__":
    sys.exit(main())

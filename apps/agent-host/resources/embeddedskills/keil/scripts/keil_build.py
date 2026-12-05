"""Keil MDK 构建 / 重建 / 清理 / 烧录。"""

from __future__ import annotations

import hashlib
import os
import re
import subprocess
import sys
import time
import xml.etree.ElementTree as ET
from pathlib import Path
from uuid import uuid4


from tool_discovery import load_tool_paths, project_config_path, resolve_uv4_settings

from keil_runtime import (  # noqa: E402
    build_artifacts,
    get_state_entry,
    hidden_subprocess_kwargs,
    json_write_lock,
    is_missing,
    load_local_config,
    load_project_config,
    load_workspace_state,
    make_result,
    make_timing,
    now_iso,
    output_json,
    parameter_context,
    resolve_param,
    save_project_config,
    save_workspace_state,
    workspace_state_path,
    workspace_root,
    ArgumentParser,
    run_cli,
)


ERRORLEVEL_MAP = {
    0: ("ok", "无错误或警告"),
    1: ("ok", "有警告"),
    2: ("error", "有错误"),
    3: ("error", "致命错误"),
    11: ("error", "无法打开工程文件"),
    12: ("error", "设备数据库缺失"),
    13: ("error", "写入错误"),
    15: ("error", "UV4 访问错误"),
    20: ("error", "未知错误"),
}

ACTION_FLAG = {
    "build": "-b",
    "rebuild": "-r",
    "clean": "-c",
    "flash": "-f",
}

UV4_TIMEOUT_SEC = 1800

GENERATED_OUTPUT_SUFFIXES = {
    ".axf",
    ".elf",
    ".hex",
    ".bin",
    ".o",
    ".d",
    ".crf",
    ".dep",
    ".htm",
    ".lnp",
    ".iex",
}

SOURCE_MANIFEST_SUFFIXES = {".c", ".h", ".s", ".ld", ".icf", ".uvprojx", ".uvproj", ".uvmpw", ".ewp"}
SOURCE_MANIFEST_SKIP = {
    ".git",
    ".mcustudio",
    "MDK-ARM",
    "EWARM",
    "EIDE",
    "Output",
    "output",
    "Objects",
    "Listings",
    "RTE",
    "build",
    "dist",
    "node_modules",
    "__pycache__",
}


def _sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _project_referenced_inputs(project_path: Path) -> list[Path]:
    """Returns files/directories referenced by the selected Keil project."""
    found: list[Path] = []
    try:
        tree = ET.parse(project_path)
    except (ET.ParseError, OSError):
        return found
    base = project_path.parent
    for element in tree.iter():
        tag = element.tag.rsplit("}", 1)[-1]
        value = (element.text or "").strip()
        if value == "":
            continue
        if tag == "FilePath":
            candidate = (base / value.replace("\\", "/")).resolve()
            if candidate.is_file():
                found.append(candidate)
        elif tag == "IncludePath":
            for item in value.split(";"):
                item = item.strip()
                if item == "":
                    continue
                candidate = (base / item.replace("\\", "/")).resolve()
                if candidate.is_file():
                    found.append(candidate)
                elif candidate.is_dir():
                    found.append(candidate)
    return found


def source_manifest_sha256(workspace: str, project: str) -> str:
    """Hash selected project inputs, including files outside the workspace root."""
    root = Path(workspace).resolve()
    project_path = Path(project).resolve()
    referenced = _project_referenced_inputs(project_path)
    candidates: list[Path] = [project_path, *referenced]
    if root.is_dir():
        candidates.extend(path for path in root.rglob("*") if path.is_file())
    explicit = {project_path, *(path.resolve() for path in referenced)}
    entries: list[str] = []
    seen: set[Path] = set()
    for path in candidates:
        try:
            resolved = path.resolve()
        except OSError:
            continue
        if (
            resolved in seen
            or not resolved.is_file()
            or resolved.suffix.lower() not in SOURCE_MANIFEST_SUFFIXES
        ):
            continue
        if resolved == project_path:
            relative = f"project:{resolved.name}"
        else:
            try:
                relative = resolved.relative_to(root).as_posix()
            except ValueError:
                # External Drivers/IncludePath input: use the project-relative
                # path so a copied sample keeps the same digest at a new root.
                relative = f"external:{Path(os.path.relpath(resolved, project_path.parent.parent)).as_posix()}"
            if resolved not in explicit and any(
                part in SOURCE_MANIFEST_SKIP for part in Path(relative).parts
            ):
                continue
        seen.add(resolved)
        entries.append(f"{_sha256_file(resolved)}  {relative}")
    # Include source files in referenced IncludePath directories even when the
    # project file lists only the directory.
    for candidate in _project_referenced_inputs(project_path):
        if not candidate.is_dir():
            continue
        for path in candidate.rglob("*"):
            resolved = path.resolve()
            if (
                not resolved.is_file()
                or resolved.suffix.lower() not in SOURCE_MANIFEST_SUFFIXES
                or resolved in seen
            ):
                continue
            relative = f"external:{Path(os.path.relpath(resolved, project_path.parent.parent)).as_posix()}"
            seen.add(resolved)
            entries.append(f"{_sha256_file(resolved)}  {relative}")
    entries.sort()
    return "sha256:" + hashlib.sha256("\n".join(entries).encode("utf-8")).hexdigest()


def artifact_sha256(artifacts: dict, fingerprints: dict) -> dict:
    hashes = {key: "sha256:" + fingerprints[key][2] for key in artifacts if key in fingerprints}
    flash_file = artifacts.get("flash_file")
    flash_hash = next((digest for key, digest in hashes.items() if artifacts[key] == flash_file), None)
    if flash_hash:
        hashes["flash_file"] = flash_hash
    return hashes


BUILD_SUMMARY = re.compile(
    r'^\s*"([^"\r\n]+)"\s*-\s*(\d+)\s+Error\(s\)\s*,\s*(\d+)\s+Warning\(s\)\.?[^\S\r\n]*$',
    re.MULTILINE | re.IGNORECASE,
)
TARGET_HEADING = re.compile(r"^(?:Rebuild|Build) target '(.+)'$", re.MULTILINE | re.IGNORECASE)


def parse_log(content: str) -> tuple[dict, list[re.Match]]:
    summaries = list(BUILD_SUMMARY.finditer(content))
    metrics = {
        "errors": sum(int(item[2]) for item in summaries),
        "warnings": sum(int(item[3]) for item in summaries),
        "flash_bytes": 0,
        "ram_bytes": 0,
    }
    size_match = re.search(
        r"Program Size:\s+Code=(\d+)\s+RO-data=(\d+)\s+RW-data=(\d+)\s+ZI-data=(\d+)",
        content,
    )
    if size_match:
        code_size, ro_data, rw_data, zi_data = map(int, size_match.groups())
        metrics["flash_bytes"] = code_size + ro_data + rw_data
        metrics["ram_bytes"] = rw_data + zi_data
    return metrics, summaries


def read_log(log_file: Path) -> str:
    try:
        data = log_file.read_bytes()
    except OSError:
        return ""
    try:
        content = data.decode("utf-8-sig")
    except UnicodeDecodeError:
        content = data.decode("mbcs" if os.name == "nt" else "utf-8", errors="replace")
    return content.replace("\r\n", "\n").replace("\r", "\n")


def _resolve_path(base_dir: Path, raw_path: str) -> Path:
    raw_path = (raw_path or "").strip()
    if not raw_path:
        return base_dir
    path = Path(raw_path)
    if path.is_absolute():
        return path
    return (base_dir / path).resolve()


def _resolve_workspace_path(workspace: Path, raw_path: str | None, default: str) -> str:
    value = default if is_missing(raw_path) else str(raw_path)
    path = Path(value)
    return str(path.resolve() if path.is_absolute() else (workspace / path).resolve())


def _resolve_project_path(workspace: Path, raw_path: str | None) -> str:
    if is_missing(raw_path):
        return ""
    path = Path(str(raw_path)).expanduser()
    return str(path.resolve() if path.is_absolute() else (workspace / path).resolve())


def _make_relative_to_workspace(workspace: Path, path: str) -> str:
    """将绝对路径转换为相对于 workspace 的相对路径"""
    try:
        p = Path(path).resolve()
        ws = workspace.resolve()
        rel = p.relative_to(ws)
        return str(rel).replace("\\", "/")
    except ValueError:
        return path


PROJECT_SUFFIXES = (".uvprojx", ".uvproj")


def _read_target(project: Path, target: str) -> tuple[str, ET.Element | None, str]:
    data = project.read_bytes()
    digest = hashlib.sha256(data).hexdigest()
    if project.suffix.lower() not in PROJECT_SUFFIXES:
        return target, None, digest
    choices = [
        (item.findtext("TargetName", "").strip(), item)
        for item in ET.fromstring(data).iter("Target")
    ]
    choices = [(name, item) for name, item in choices if name]
    matches = [(name, item) for name, item in choices if not target or name == target]
    if len(matches) != 1:
        names = ", ".join(name for name, _ in choices)
        raise ValueError(f"无法确定唯一 Keil Target：{target or '未指定'}。候选：{names or '无'}")
    name, item = matches[0]
    return name, item.find("TargetOption/TargetCommonOption"), digest


def _output_paths(project: Path, common: ET.Element) -> tuple[Path, dict[str, Path]]:
    directory = _resolve_path(project.parent, common.findtext("OutputDirectory", ""))
    name = common.findtext("OutputName", project.stem).strip()
    paths = {
        "axf_file": directory / f"{name}.axf",
        "elf_file": directory / f"{name}.elf",
        "bin_file": directory / f"{name}.bin",
    }
    if name:
        paths["program"] = directory / name  # C51 can report an extensionless executable.
    if common.findtext("CreateHexFile", "").strip() == "1":
        paths["hex_file"] = directory / f"{name}.hex"
    return directory, paths


def _fingerprint(path: Path) -> list | None:
    try:
        if not path.is_file():
            return None
        info = path.stat()
        if not info.st_size:
            return None
        digest = _sha256_file(path)
        after = path.stat()
        if (info.st_size, info.st_mtime_ns) == (after.st_size, after.st_mtime_ns):
            return [info.st_size, info.st_mtime_ns, digest]
    except OSError:
        pass
    return None


def _is_noop(log: str, summary: re.Match, target: str) -> bool:
    if not re.search(r"^Build target '" + re.escape(target) + r"'$", log, re.MULTILINE):
        return False
    remaining = log[:summary.start()] + log[summary.end():]
    return all(
        not line.strip() or line == f"Build target '{target}'"
        or line.startswith(("*** Using Compiler ", "Build Time Elapsed:"))
        for line in remaining.splitlines()
    )


def _collect_target_artifacts(
    action: str, project: Path, target: str, common: ET.Element, log: str,
    summary: re.Match, before: dict, previous: dict,
) -> tuple[dict, dict, str]:
    directory, paths = _output_paths(project, common)
    reported = _resolve_path(project.parent, summary[1].replace("\\", "/")).resolve()
    native = next(
        (key for key in ("elf_file", "axf_file", "program") if key in paths and paths[key].resolve() == reported),
        "",
    )
    if not native:
        return {}, {}, ""
    verified = {}
    noop = action == "build" and _is_noop(log, summary, target)
    hex_written = bool(re.search(
        r"^FromELF:[^\S\r\n]+creating hex file\.\.\.[^\S\r\n]*$",
        log, re.MULTILINE | re.IGNORECASE,
    )) or any(
        _resolve_path(project.parent, source.replace("\\", "/")).resolve() == reported
        for source in re.findall(r'^creating hex file from "([^"\r\n]+)"\.\.\.', log, re.MULTILINE | re.IGNORECASE)
    )
    for key, path in paths.items():
        current = _fingerprint(path)
        if current is None:
            continue
        generated = current != before.get(key)
        if key == native:
            generated |= bool(re.search(r"^linking\.\.\.$", log, re.MULTILINE | re.IGNORECASE))
        elif key == "hex_file":
            generated |= hex_written
        if generated or (noop and current == previous.get(key) == before.get(key)):
            verified[key] = current

    details = _verified_artifacts(directory, paths, verified)
    if native not in verified:
        return {}, {}, ""
    return details, verified, native


def _verified_artifacts(directory: Path, paths: dict, verified: dict) -> dict:
    details = {key: str(paths[key].resolve()) for key in verified if key != "program"}
    debug_file = details.get("elf_file") or details.get("axf_file")
    if debug_file:
        details["debug_file"] = debug_file
    flash_file = details.get("hex_file") or details.get("bin_file") or debug_file
    if flash_file:
        details["flash_file"] = flash_file
    if directory.is_dir():
        details["output_dir"] = str(directory.resolve())
    return details


def _cleanup_generated_outputs(project: Path, common: ET.Element) -> dict:
    output_dir, _ = _output_paths(project, common)
    if not output_dir.is_dir():
        return {}
    output_name = common.findtext("OutputName", project.stem).strip()

    removed: list[str] = []
    for item in output_dir.iterdir():
        generated = (
            item.suffix.lower() in GENERATED_OUTPUT_SUFFIXES
            or item.name.lower() in GENERATED_OUTPUT_SUFFIXES
            or item.name == output_name
        )
        if not generated or item.is_symlink() or not item.is_file():
            continue
        try:
            item.unlink()
            removed.append(str(item.resolve()))
        except OSError:
            continue

    details: dict[str, object] = {
        "output_dir": str(output_dir.resolve()),
        "removed_files": removed,
        "removed_count": len(removed),
    }
    return details


def _build_summary(action: str, status: str, metrics: dict) -> str:
    errors = metrics.get("errors", 0)
    warnings = metrics.get("warnings", 0)
    if status == "error":
        return f"{action} 失败，errors={errors} warnings={warnings}"
    if action in ("build", "rebuild"):
        return f"{action} 成功，errors={errors} warnings={warnings}"
    return f"{action} 成功"


def _next_actions(action: str, artifacts: dict) -> list[str]:
    actions: list[str] = []
    if action in ("build", "rebuild") and artifacts.get("flash_file"):
        actions.append("可直接复用 artifacts.flash_file 继续 flash")
    if action in ("build", "rebuild") and artifacts.get("debug_file"):
        actions.append("可直接复用 artifacts.debug_file 继续 gdb 调试")
    return actions


def _extract_uv4_error(
    action: str,
    proc: subprocess.CompletedProcess[str],
    log_file: Path,
    errorlevel_desc: str,
) -> dict:
    log_tail = ""
    if log_file.exists():
        try:
            lines = log_file.read_text(encoding="utf-8", errors="replace").splitlines()
            log_tail = "\n".join(lines[-40:])
        except OSError:
            log_tail = ""

    combined = "\n".join(
        part for part in (proc.stdout, proc.stderr, log_tail) if part
    ).strip()
    if action == "flash":
        flash_failed = re.search(
            r"(Flash Download failed\s+-\s+.+)", combined, re.IGNORECASE
        )
        if flash_failed:
            return {"code": "flash_failed", "message": flash_failed.group(1).strip()}
        if re.search(r"Programming Failed!", combined, re.IGNORECASE):
            return {"code": "flash_failed", "message": "Programming Failed"}

    patterns = [
        (r"\*\*\*\s*error\s+\d+:\s+(.+)", "uv4_error"),
        (r"Error:\s+(.+)", "uv4_error"),
    ]
    for pattern, code in patterns:
        match = re.search(pattern, combined, re.IGNORECASE)
        if match:
            return {"code": code, "message": match.group(1).strip()}

    return {
        "code": f"{action}_failed",
        "message": errorlevel_desc or "UV4 执行失败",
    }


def _uv4_error(action: str, code: str, message: str, details: dict) -> dict:
    return {"status": "error", "action": action, "details": details,
            "error": {"code": code, "message": message}}


def run_uv4(
    uv4_exe: str, action: str, project: Path, target: str, log_dir: str,
    clean_first: bool, workspace: Path, common: ET.Element | None,
    source_manifest: str, previous: dict,
) -> dict:
    log_path = Path(log_dir).resolve()
    log_path.mkdir(parents=True, exist_ok=True)
    log_file = log_path / f"{project.stem}-{action}-{uuid4().hex}.log"
    build = action in ("build", "rebuild")
    before = {}
    if build and common is not None:
        _, paths = _output_paths(project, common)
        before = {key: _fingerprint(path) for key, path in paths.items()}

    flag = "-cr" if action == "rebuild" and clean_first else ACTION_FLAG[action]
    cmd = [uv4_exe, flag, str(project), "-j0", "-o", str(log_file)]
    if target:
        cmd.extend(["-t", target])
    details = {"project": str(project), "target": target, "log_file": str(log_file),
               "command": " ".join(cmd), "source_manifest_sha256": source_manifest}

    try:
        proc = subprocess.run(
            cmd, capture_output=True, text=True, timeout=UV4_TIMEOUT_SEC,
            cwd=str(project.parent), encoding="utf-8", errors="replace",
            **hidden_subprocess_kwargs(),
        )
    except subprocess.TimeoutExpired:
        return _uv4_error(action, "timeout", f"UV4.exe 执行超时({UV4_TIMEOUT_SEC}s)", details)
    except OSError as exc:
        return _uv4_error(action, "exec_error", str(exc), details)

    content = read_log(log_file)
    metrics, summaries = parse_log(content)
    status, description = ERRORLEVEL_MAP.get(proc.returncode, ("error", f"未知返回码: {proc.returncode}"))
    details.update(errorlevel=proc.returncode, errorlevel_desc=description)
    if action == "flash":
        flash_output = "\n".join((proc.stdout, proc.stderr, content))
        failure = FLASH_FAILURE.search(flash_output)
        if failure:
            return _uv4_error(action, "flash_failed", failure.group(0).strip(), details)
        details["verified"] = FLASH_VERIFIED.search(flash_output) is not None
    if status == "error" or metrics["errors"]:
        error = _extract_uv4_error(action, proc, log_file, description)
        return _uv4_error(action, error["code"], error["message"], details)
    if not log_file.is_file():
        details["log_missing"] = True
        return _uv4_error(action, "uv4_log_missing", "UV4 未生成本次操作日志", details)

    result = {"status": "ok", "action": action, "metrics": metrics, "details": details}
    if action == "clean" and common is not None:
        details.update(_cleanup_generated_outputs(project, common))
    if not build:
        return result

    after = source_manifest_sha256(str(workspace), str(project))
    details["source_manifest_after"] = after
    if after != source_manifest:
        details["source_changed_during_build"] = True
        return _uv4_error(action, "source_changed_during_build", "构建期间源码摘要发生变化，构建回执不可归属", details)

    headings = list(TARGET_HEADING.finditer(content))
    valid_summary = bool(summaries) and len(headings) <= len(summaries)
    if valid_summary and headings and headings[-1].start() > summaries[-1].start():
        valid_summary = False
    if project.suffix.lower() in PROJECT_SUFFIXES:
        valid_summary &= len(summaries) == 1 and (not headings or (len(headings) == 1 and headings[0][1] == target))
    if not valid_summary or re.search(r"^Target not created\.", content, re.M | re.I):
        return _uv4_error(action, "build_log_unverified", "当前 UV4 日志缺少匹配的构建完成摘要，无法确认结果", details)

    if common is not None:
        artifacts, fingerprints, native = _collect_target_artifacts(
            action, project, target, common, content, summaries[-1], before, previous,
        )
        details.update(artifacts)
        result.update(fingerprints=fingerprints, native=native)
    return result


FLASH_FAILURE = re.compile(r"Flash Download failed[^\r\n]*|Programming Failed!?", re.I)
FLASH_VERIFIED = re.compile(r"^[ \t]*Verify OK\.?[ \t]*\r?$", re.I | re.M)


def _verified_fingerprints(project: Path, common: ET.Element, attempt: dict, digest: str, manifest: str) -> dict:
    if attempt.get("status") != "ok" or attempt.get("project_digest") != digest:
        return {}
    if attempt.get("source_manifest_sha256") != manifest:
        return {}
    fingerprints = get_state_entry(attempt, "fingerprints")
    native = attempt.get("native")
    if native not in ("axf_file", "elf_file", "program") or native not in fingerprints:
        return {}
    _, paths = _output_paths(project, common)
    if any(key not in paths or not fingerprint or _fingerprint(paths[key]) != fingerprint
           for key, fingerprint in fingerprints.items()):
        return {}
    return fingerprints


def _result_artifacts(details: dict) -> dict:
    keys = ("axf_file", "elf_file", "hex_file", "bin_file", "flash_file", "debug_file", "output_dir", "log_file")
    return build_artifacts(**{key: details.get(key) for key in keys})


def _run_attempt(
    uv4_exe: str, action: str, project: Path, target: str, log_dir: str,
    clean_first: bool, workspace: Path,
) -> dict:
    details = {"project": str(project), "target": target, "log_dir": log_dir}
    try:
        with json_write_lock(workspace_state_path(str(workspace))):
            return _run_locked(uv4_exe, action, project, target, log_dir, clean_first, workspace)
    except (OSError, TypeError) as exc:
        return _uv4_error(action, "keil_state_error", f"无法完成 Keil 工作区操作：{exc}", details)


def _run_locked(
    uv4_exe: str, action: str, project: Path, target: str, log_dir: str,
    clean_first: bool, workspace: Path,
) -> dict:
    details = {"project": str(project), "target": target, "log_dir": log_dir}
    if not project.is_file():
        return _uv4_error(action, "project_not_found", f"工程文件不存在: {project}", details)
    if not Path(uv4_exe).is_file():
        return _uv4_error(action, "uv4_not_found", f"UV4.exe 不存在: {uv4_exe}", details)
    aggregate = project.suffix.lower() == ".uvmpw"
    if action == "flash" and aggregate:
        return _uv4_error(action, "build_not_clean",
                          "请指定 .uvmpw 中要烧录的 .uvprojx 或 .uvproj 和 Target，再构建并使用同一目标烧录", details)
    try:
        target, common, digest = _read_target(project, target)
    except (ValueError, ET.ParseError) as exc:
        return _uv4_error(action, "keil_target_invalid", str(exc), details)
    details["target"] = target

    state = load_workspace_state(str(workspace))
    if not isinstance(state, dict):
        state = {}
    attempts = get_state_entry(state, "build_attempts")
    project_key = os.path.normcase(str(project))
    records = get_state_entry(attempts, project_key)
    previous = get_state_entry(records, target)
    build = action in ("build", "rebuild")
    affects_project = action == "clean" or (action == "rebuild" and clean_first)
    fingerprints = {}

    if action != "flash":
        if aggregate:
            attempts.clear()
        elif affects_project:
            records.clear()
        if not aggregate:
            records[target] = {"status": "pending", "action": action}
            attempts[project_key] = records
        last_build = get_state_entry(state, "last_build")
        prior_key = os.path.normcase(_resolve_project_path(workspace, last_build.get("project")))
        if aggregate or (prior_key == project_key and (affects_project or last_build.get("target") == target)):
            state["last_build"] = {key: last_build[key] for key in ("provider", "project", "target", "log_dir")
                                   if key in last_build}
        state["build_attempts"] = attempts
        save_workspace_state(state, str(workspace))

    manifest = source_manifest_sha256(str(workspace), str(project))
    if common is not None and not affects_project:
        fingerprints = _verified_fingerprints(project, common, previous, digest, manifest)
    if action == "flash" and not fingerprints:
        return _uv4_error(action, "build_not_clean",
                          "无法验证此工程和 Target 的最近构建产物。请先执行 build 或 rebuild", details)

    result = run_uv4(uv4_exe, action, project, target, log_dir, clean_first, workspace, common, manifest, fingerprints)
    success = result["status"] == "ok"
    if action != "flash" and not aggregate:
        records[target] = {
            "status": result["status"], "action": action, "project_digest": digest,
            "source_manifest_sha256": manifest, "fingerprints": result.get("fingerprints", {}),
            "native": result.get("native", ""),
        }
        # Save the last attempt independently of the config and the result receipt.
        save_workspace_state(state, str(workspace))
    if not success:
        return result

    result_details = result["details"]
    if action == "flash" and common is not None:
        directory, paths = _output_paths(project, common)
        result_details.update(_verified_artifacts(directory, paths, fingerprints))
    elif build:
        fingerprints = result.get("fingerprints", {})
        if not fingerprints:
            result_details["artifact_unverified"] = True

    artifacts = _result_artifacts(result_details)
    result_details["artifact_sha256"] = artifact_sha256(artifacts, fingerprints)
    result["artifacts"] = artifacts
    state_key = "last_build" if build else "last_flash" if action == "flash" else ""
    if state_key:
        state[state_key] = {
            "provider": "keil", "action": action, "project": str(project), "target": target,
            "log_dir": log_dir, "source_manifest_sha256": manifest, "command": result_details.get("command"),
            "artifact_sha256": result_details["artifact_sha256"], "artifacts": artifacts,
            **artifacts, "timestamp": now_iso(),
        }
        path = save_workspace_state(state, str(workspace))
        saved = load_workspace_state(str(workspace))
        result["state"] = {"workspace": str(workspace), "file": str(path),
                           "updated_keys": [state_key], state_key: get_state_entry(saved, state_key)}
    save_project_config(str(workspace), {
        "project": _make_relative_to_workspace(workspace, str(project)),
        "target": target,
        "log_dir": _make_relative_to_workspace(workspace, log_dir),
    })
    return result


def main() -> None:
    parser = ArgumentParser(description="Keil MDK 构建/重建/清理/烧录")
    parser.add_argument("action", choices=["build", "rebuild", "clean", "flash"])
    parser.add_argument("--uv4", default=None, help="UV4.exe 路径")
    parser.add_argument("--project", default=None, help="工程文件路径")
    parser.add_argument("--target", default=None, help="Target 名称")
    parser.add_argument("--log-dir", default=None, help="日志输出目录")
    parser.add_argument("--clean-first", action="store_true", help="rebuild 时先 clean")
    parser.add_argument("--config", default=None, help="skill config.json 路径")
    parser.add_argument("--tool-config", type=Path, help="用户级工具路径 JSON 文件")
    parser.add_argument(
        "--workspace", default=None, help="workspace 根目录，默认当前目录"
    )
    parser.add_argument("--json", action="store_true", dest="as_json")
    args = parser.parse_args()

    started_at = now_iso()
    started_ts = time.time()
    workspace = workspace_root(args.workspace)

    # 加载三层配置：环境级、工程级、状态
    project_config = load_project_config(str(workspace))
    state = load_workspace_state(str(workspace))
    last_build = get_state_entry(state, "last_build")

    parameter_sources: dict[str, str] = {}
    try:
        if args.config:
            local_config = json.loads(Path(args.config).read_text(encoding="utf-8-sig"))
        else:
            local_config = load_local_config(__file__)
        if not isinstance(local_config, dict):
            raise ValueError(f"{args.config or 'Keil config.json'} 应为配置对象")
        user_tools = load_tool_paths(args.tool_config, required=True) if args.tool_config else {}
        project_tools = load_tool_paths(project_config_path(workspace))
        uv4 = resolve_uv4_settings(args.uv4, user_tools, local_config, project_tools)
        uv4_exe = uv4.path
        parameter_sources["uv4"] = uv4.source
        if not uv4_exe:
            raise ValueError(uv4.error or "找不到 Keil 可执行文件 UV4.exe")

        # project: CLI > 工程级配置 > 本技能状态文件 > 必需
        project, parameter_sources["project"] = resolve_param(
            "project",
            args.project,
            normalize_as_path=True,
            workspace=str(workspace),
        )
        # 工程级配置（优先于 state）
        if is_missing(project) and not is_missing(project_config.get("project")):
            project = _resolve_project_path(workspace, project_config.get("project"))
            parameter_sources["project"] = "project_config:project"
        # state.json（最后 fallback）
        if is_missing(project) and not is_missing(last_build.get("project")):
            project = _resolve_project_path(workspace, str(last_build.get("project")))
            parameter_sources["project"] = "state:project"
        if is_missing(project):
            raise ValueError("缺少必要参数: project")

        # target: CLI > 工程级配置 > 本技能状态文件
        target, parameter_sources["target"] = resolve_param(
            "target",
            args.target,
        )
        # Saved Target names only apply to the project they were resolved for.
        selected_project = os.path.normcase(project)
        configured_project = os.path.normcase(_resolve_project_path(workspace, project_config.get("project")))
        previous_project = os.path.normcase(_resolve_project_path(workspace, last_build.get("project")))
        if (
            is_missing(target)
            and configured_project in ("", selected_project)
            and not is_missing(project_config.get("target"))
        ):
            target = project_config.get("target")
            parameter_sources["target"] = "project_config:target"
        if is_missing(target) and previous_project == selected_project and not is_missing(last_build.get("target")):
            target = last_build.get("target")
            parameter_sources["target"] = "state:target"

        # log_dir: CLI > 工程级配置 > 环境级配置 > 默认值(.mcustudio/embeddedskills/build)
        log_dir_raw = (
            args.log_dir or project_config.get("log_dir") or local_config.get("log_dir")
        )
        log_dir = _resolve_workspace_path(
            workspace, log_dir_raw, ".mcustudio/embeddedskills/build"
        )
        if args.log_dir:
            parameter_sources["log_dir"] = "cli"
        elif project_config.get("log_dir"):
            parameter_sources["log_dir"] = "project_config:log_dir"
        elif local_config.get("log_dir"):
            parameter_sources["log_dir"] = "config:log_dir"
        else:
            parameter_sources["log_dir"] = "default"
    except (OSError, ValueError) as exc:
        result = make_result(
            status="error",
            action=args.action,
            summary=str(exc),
            details={},
            context=parameter_context(
                provider="keil",
                workspace=str(workspace),
                parameter_sources=parameter_sources,
            ),
            error={"code": "missing_param", "message": str(exc)},
            timing=make_timing(started_at, (time.time() - started_ts) * 1000),
        )
        if args.as_json:
            output_json(result)
        else:
            print(f"错误: {exc}", file=sys.stderr)
        sys.exit(1)

    raw_result = _run_attempt(
        uv4_exe, args.action, Path(project).resolve(), target or "", log_dir, args.clean_first, workspace,
    )
    details = {**raw_result["details"], "uv4": uv4_exe}
    error = raw_result.get("error")
    metrics = raw_result.get("metrics", {})
    artifacts = raw_result.get("artifacts", {})
    summary = error["message"] if error else _build_summary(args.action, raw_result["status"], metrics)
    next_actions = _next_actions(args.action, artifacts)
    if details.get("artifact_unverified"):
        summary += "，当前产物未验证"
        if Path(project).suffix.lower() != ".uvmpw":
            next_actions.append("需要使用产物时，请对同一子工程和 Target 执行 rebuild")
    if not parameter_sources["target"] and details.get("target"):
        parameter_sources["target"] = "auto:project_target"
    result = make_result(
        status=raw_result["status"],
        action=args.action,
        summary=summary,
        details=details,
        context=parameter_context(
            provider="keil",
            workspace=str(workspace),
            parameter_sources=parameter_sources,
        ),
        artifacts=artifacts,
        metrics=metrics,
        state=raw_result.get("state"),
        next_actions=next_actions,
        timing=make_timing(started_at, (time.time() - started_ts) * 1000),
        error=error,
    )

    if args.as_json:
        output_json(result)
        if result["status"] == "error":
            sys.exit(1)
        return

    if result["status"] == "ok":
        print(f"[{args.action}] {result['summary']}")
        if result.get("artifacts", {}).get("log_file"):
            print(f"  日志: {result['artifacts']['log_file']}")
        if result.get("artifacts", {}).get("flash_file"):
            print(f"  Flash: {result['artifacts']['flash_file']}")
        if result.get("artifacts", {}).get("debug_file"):
            print(f"  Debug: {result['artifacts']['debug_file']}")
    else:
        error = result.get("error", {})
        print(
            f"[{args.action}] 失败 — {error.get('message', result['summary'])}",
            file=sys.stderr,
        )
        if result.get("details", {}).get("log_file"):
            print(f"  日志: {result['details']['log_file']}", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    run_cli(main)

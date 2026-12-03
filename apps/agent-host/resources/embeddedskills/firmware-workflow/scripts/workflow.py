from __future__ import annotations

import argparse
import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
import xml.etree.ElementTree as ET


BUILD_BACKENDS = ("gcc", "keil", "eide")
PROBE_BACKENDS = ("pyocd", "jlink", "openocd", "probe-rs")
STAGES = ("build", "flash", "debug", "observe")
ARTIFACT_SUFFIXES = {".elf", ".axf", ".hex", ".bin"}
SKIP_DIRECTORIES = {".git", ".venv", ".embeddedskills", "node_modules", "__pycache__"}
NATIVE_TOOLS = {
    "uv4": ("UV4.exe", "UV4"),
    "iarbuild": ("IarBuild.exe", "IarBuild"),
    "cmake": ("cmake",),
    "make": ("make", "mingw32-make"),
    "gcc": ("arm-none-eabi-gcc",),
    "unify_builder": ("unify_builder", "unify_builder.exe"),
    "pyocd": ("pyocd",),
    "openocd": ("openocd",),
    "jlink": ("JLink.exe", "JLinkExe"),
    "jlink_gdb": ("JLinkGDBServerCL.exe", "JLinkGDBServerCLExe"),
    "probe_rs": ("probe-rs",),
    "gdb": ("arm-none-eabi-gdb", "gdb-multiarch"),
}
OPTIONAL_MODULES = {
    "pyserial": "serial",
    "pyocd": "pyocd",
    "python-can": "can-bus",
    "pymodbus": "pymodbus",
    "PyVISA": "pyvisa",
    "logic2-automation": "saleae",
}
SERIAL_PREFERRED_CHIPS = ("ch340", "cp210", "ft232", "ftdi", "usb-serial", "usb serial")


class Parser(argparse.ArgumentParser):
    def error(self, message):
        raise ValueError(message)


def read_object(path: Path) -> dict:
    if not path.exists():
        return {}
    value = json.loads(path.read_text(encoding="utf-8-sig"))
    if not isinstance(value, dict):
        raise ValueError(f"{path} 应为 JSON 对象")
    return value


def section(mapping: dict, key: str) -> dict:
    value = mapping.get(key, {})
    if not isinstance(value, dict):
        raise ValueError(f"{key} 应为配置对象")
    return value


def project_config_path(workspace: Path) -> Path:
    root = workspace.resolve()
    target = root / "mcustudio.json"
    if target.exists():
        if (
            target.is_symlink()
            or target.resolve().parent != root
            or target.stat().st_nlink != 1
        ):
            raise ValueError("mcustudio.json 不是工程根目录中的普通文件")
    return target


def project_tool_paths(workspace: Path) -> dict[str, str]:
    tools = read_object(project_config_path(workspace)).get("tools")
    if not isinstance(tools, dict):
        return {}
    return {
        key: value.strip()
        for key, value in tools.items()
        if isinstance(key, str) and isinstance(value, str) and value.strip()
    }


def write_json_atomic(path: Path, data: dict) -> None:
    fd, temporary = tempfile.mkstemp(
        prefix=".mcustudio-", suffix=".tmp", dir=str(path.parent)
    )
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as handle:
            json.dump(data, handle, ensure_ascii=False, indent=2)
            handle.write("\n")
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, path)
    except BaseException:
        try:
            os.unlink(temporary)
        except OSError:
            pass
        raise


def remember_tool(workspace: Path, name: str, value: str) -> dict:
    path = _expand_path(value)
    if path is None or not path.is_absolute() or not path.is_file():
        raise ValueError(f"工具路径不存在或不是绝对路径：{value}")
    target = project_config_path(workspace)
    data = read_object(target)
    tools = data.get("tools")
    if tools is not None and not isinstance(tools, dict):
        raise ValueError("mcustudio.json 的 tools 必须是对象")
    data["schemaVersion"] = data.get("schemaVersion", 1)
    data["tools"] = {**(tools or {}), name: str(path.resolve())}
    write_json_atomic(target, data)
    return {
        "workspace": str(workspace),
        "file": str(target),
        "name": name,
        "path": data["tools"][name],
    }


_UNINSTALL_CACHE: list[dict[str, str]] | None = None
_UNINSTALL_KEYS = (
    r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall",
    r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall",
)


def _registry_read(hive: str, key: str, value: str) -> str:
    """Read one Windows registry value; any missing key or non-Windows host is empty."""
    if sys.platform != "win32":
        return ""
    try:
        import winreg

        root = {
            "HKLM": winreg.HKEY_LOCAL_MACHINE,
            "HKCU": winreg.HKEY_CURRENT_USER,
        }[hive]
        with winreg.OpenKey(root, key) as handle:
            data, _ = winreg.QueryValueEx(handle, value)
        return str(data).strip()
    except (KeyError, OSError, ValueError):
        return ""


def _registry_subkeys(hive: str, key: str) -> list[str]:
    if sys.platform != "win32":
        return []
    try:
        import winreg

        root = {
            "HKLM": winreg.HKEY_LOCAL_MACHINE,
            "HKCU": winreg.HKEY_CURRENT_USER,
        }[hive]
        names = []
        with winreg.OpenKey(root, key) as handle:
            index = 0
            while True:
                try:
                    names.append(winreg.EnumKey(handle, index))
                except OSError:
                    break
                index += 1
        return names
    except (KeyError, OSError):
        return []


def _windows_uninstall_entries() -> list[dict[str, str]]:
    """Enumerate installed programs once; used only for vendor install roots."""
    global _UNINSTALL_CACHE
    if _UNINSTALL_CACHE is not None:
        return _UNINSTALL_CACHE
    entries: list[dict[str, str]] = []
    if sys.platform == "win32":
        for hive in ("HKLM", "HKCU"):
            for base in _UNINSTALL_KEYS:
                for name in _registry_subkeys(hive, base):
                    key = f"{base}\\{name}"
                    display = _registry_read(hive, key, "DisplayName")
                    if not display:
                        continue
                    entries.append(
                        {
                            "name": display,
                            "location": _registry_read(hive, key, "InstallLocation"),
                            "icon": _registry_read(hive, key, "DisplayIcon"),
                        }
                    )
    _UNINSTALL_CACHE = entries
    return entries


def _expand_path(value: str) -> Path | None:
    text = os.path.expandvars(value.strip().strip('"'))
    return Path(text) if text else None


def _dedupe_paths(paths: list[Path]) -> list[Path]:
    result: list[Path] = []
    seen: set[str] = set()
    for path in paths:
        key = os.path.normcase(os.path.abspath(str(path)))
        if key not in seen:
            seen.add(key)
            result.append(path)
    return result


def _keil_uv4_path_candidates(value: str) -> list[Path]:
    """Turn a Keil MDK install root (usually the ARM directory) into UV4 candidates."""
    path = _expand_path(value)
    if path is None:
        return []
    if path.name.casefold() == "uv4.exe":
        return [path]
    return [
        path / "UV4" / "UV4.exe",
        path / "UV4.exe",
        path.parent / "UV4" / "UV4.exe",
        path.parent / "UV4.exe",
    ]


def _keil_uv4_candidates() -> list[Path]:
    values: list[str] = []
    for hive in ("HKLM", "HKCU"):
        for key in (
            r"SOFTWARE\WOW6432Node\Keil\Products\MDK",
            r"SOFTWARE\Keil\Products\MDK",
        ):
            for name in ("Path", "InstallPath"):
                value = _registry_read(hive, key, name)
                if value:
                    values.append(value)
    for entry in _windows_uninstall_entries():
        if re.search(r"Keil|uVision", entry["name"], re.IGNORECASE):
            if entry["icon"]:
                values.append(entry["icon"].split(",")[0])
            if entry["location"]:
                values.append(entry["location"])
    for name in ("MCU_UV4", "KEIL_ROOT", "KEIL_PATH"):
        value = os.environ.get(name, "")
        if value:
            values.append(value)
    return _dedupe_paths(
        [
            candidate
            for value in values
            for candidate in _keil_uv4_path_candidates(value)
        ]
    )


def _iar_build_path_candidates(value: str) -> list[Path]:
    path = _expand_path(value)
    if path is None:
        return []
    if path.name.casefold() in {"iarbuild", "iarbuild.exe"}:
        return [path]
    candidates = [
        path / "common" / "bin" / "IarBuild.exe",
        path / "bin" / "IarBuild.exe",
        path / "arm" / "bin" / "IarBuild.exe",
    ]
    if path.name.casefold() in {"iaridepm.exe", "iaridepm"}:
        candidates.insert(0, path.parent / "IarBuild.exe")
    return candidates


def _iar_build_candidates() -> list[Path]:
    values: list[str] = []
    for hive in ("HKLM", "HKCU"):
        for key in (
            r"SOFTWARE\IAR Systems\Embedded Workbench\5.0\EWARM",
            r"SOFTWARE\WOW6432Node\IAR Systems\Embedded Workbench\5.0\EWARM",
            r"SOFTWARE\IAR Systems\Embedded Workbench\5.0\Locations",
            r"SOFTWARE\WOW6432Node\IAR Systems\Embedded Workbench\5.0\Locations",
        ):
            for name in ("InstallPath", "LastInstallPath", "ExePath"):
                value = _registry_read(hive, key, name)
                if value:
                    values.append(value)
            for subkey in _registry_subkeys(hive, key):
                for name in ("InstallPath", "LastInstallPath", "ExePath"):
                    value = _registry_read(hive, f"{key}\\{subkey}", name)
                    if value:
                        values.append(value)
    for entry in _windows_uninstall_entries():
        if re.search(r"IAR Embedded Workbench", entry["name"], re.IGNORECASE):
            if entry["location"]:
                values.append(entry["location"])
            if entry["icon"]:
                values.append(entry["icon"].split(",")[0])
    for name in ("MCU_BUILD_IAR", "IAR_ROOT", "EWARM_ROOT"):
        value = os.environ.get(name, "")
        if value:
            values.append(value)
    return _dedupe_paths(
        [
            candidate
            for value in values
            for candidate in _iar_build_path_candidates(value)
        ]
    )


def _jlink_candidates(executable: str) -> list[Path]:
    roots: list[Path] = []
    for name in ("JLINK_ROOT", "SEGGER_ROOT"):
        value = os.environ.get(name, "")
        if value and (path := _expand_path(value)) is not None:
            roots.append(path)
    for entry in _windows_uninstall_entries():
        if re.search(r"SEGGER|J-Link", entry["name"], re.IGNORECASE):
            for value in (entry["location"], entry["icon"]):
                if value and (path := _expand_path(value.split(",")[0])) is not None:
                    roots.append(
                        path.parent if path.name.casefold() == "jlink.exe" else path
                    )
    for base in (
        os.environ.get("ProgramFiles", ""),
        os.environ.get("ProgramFiles(x86)", ""),
        "C:/Program Files",
        "C:/Program Files (x86)",
    ):
        if base:
            roots.append(Path(base) / "SEGGER")
    candidates: list[Path] = []
    for root in _dedupe_paths(roots):
        candidates.extend(
            [
                root / executable,
                *sorted(root.glob(f"JLink*/{executable}")),
            ]
        )
    return _dedupe_paths(candidates)


def _gnu_arm_candidates(executable: str) -> list[Path]:
    roots: list[Path] = []
    for name in ("MCU_GCC_ROOT", "GCC_ROOT", "ARM_GCC_ROOT"):
        value = os.environ.get(name, "")
        if value and (path := _expand_path(value)) is not None:
            roots.append(path)
    for base in (
        os.environ.get("ProgramFiles", ""),
        os.environ.get("ProgramFiles(x86)", ""),
        os.environ.get("LOCALAPPDATA", ""),
    ):
        if not base:
            continue
        directory = Path(base)
        roots.extend(sorted(directory.glob("GNU Arm Embedded Toolchain/*/bin")))
        roots.extend(sorted(directory.glob("Arm GNU Toolchain arm-none-eabi/*/bin")))
    home = Path.home()
    roots.extend(sorted((home / ".eide" / "tools").glob("*/bin")))
    for entry in _windows_uninstall_entries():
        if re.search(
            r"GNU Arm Embedded Toolchain|Arm GNU Toolchain",
            entry["name"],
            re.IGNORECASE,
        ):
            for value in (entry["location"], entry["icon"]):
                path = _expand_path(value.split(",")[0]) if value else None
                if path is not None:
                    roots.append(
                        path.parent if path.suffix.casefold() == ".exe" else path
                    )
    candidates = [
        root / executable
        if root.name.casefold() == "bin"
        else root / "bin" / executable
        for root in roots
    ]
    for base in (
        os.environ.get("ProgramFiles(x86)", ""),
        os.environ.get("ProgramFiles", ""),
    ):
        if base:
            candidates.append(Path(base) / "PuyaSDE" / "tool" / "bin" / executable)
    return _dedupe_paths(candidates)


def _openocd_candidates() -> list[Path]:
    candidates: list[Path] = []
    for name in ("MCU_OPENOCD", "OPENOCD_ROOT"):
        value = os.environ.get(name, "")
        if value and (path := _expand_path(value)) is not None:
            if path.name.casefold() == "openocd.exe":
                candidates.append(path)
            else:
                candidates.extend([path / "openocd.exe", path / "bin" / "openocd.exe"])
    for base in (
        os.environ.get("ProgramFiles(x86)", ""),
        os.environ.get("ProgramFiles", ""),
    ):
        if base:
            directory = Path(base)
            candidates.append(directory / "PuyaSDE" / "openocd" / "bin" / "openocd.exe")
            candidates.extend(sorted(directory.glob("OpenOCD*/bin/openocd.exe")))
            candidates.extend(sorted(directory.glob("openocd*/bin/openocd.exe")))
    for value in ("C:/msys64/mingw64/bin/openocd.exe",):
        candidates.append(Path(value))
    for entry in _windows_uninstall_entries():
        if re.search(r"OpenOCD", entry["name"], re.IGNORECASE) and entry["location"]:
            candidates.append(Path(entry["location"]) / "bin" / "openocd.exe")
    return _dedupe_paths(candidates)


def _make_candidates() -> list[Path]:
    home = Path.home()
    candidates = [
        home / ".eide" / "bin" / "builder" / "msys" / "bin" / "make.exe",
        Path("C:/msys64/usr/bin/make.exe"),
        Path("C:/msys64/mingw64/bin/mingw32-make.exe"),
    ]
    for name in ("MCU_MAKE", "MAKE_ROOT"):
        value = os.environ.get(name, "")
        path = _expand_path(value) if value else None
        if path is not None:
            candidates.append(
                path if path.suffix.casefold() == ".exe" else path / "make.exe"
            )
    for base in (
        os.environ.get("ProgramFiles(x86)", ""),
        os.environ.get("ProgramFiles", ""),
    ):
        if base:
            directory = Path(base)
            candidates.append(directory / "PuyaSDE" / "msys" / "bin" / "make.exe")
            candidates.append(directory / "Git" / "usr" / "bin" / "make.exe")
    return _dedupe_paths(candidates)


def _cmake_candidates() -> list[Path]:
    candidates: list[Path] = []
    for name in ("MCU_CMAKE", "CMAKE_ROOT"):
        value = os.environ.get(name, "")
        path = _expand_path(value) if value else None
        if path is not None:
            candidates.append(
                path
                if path.name.casefold() == "cmake.exe"
                else path / "bin" / "cmake.exe"
            )
    for base in (
        os.environ.get("ProgramFiles", ""),
        os.environ.get("ProgramFiles(x86)", ""),
        os.environ.get("LOCALAPPDATA", ""),
    ):
        if base:
            directory = Path(base)
            candidates.append(directory / "CMake" / "bin" / "cmake.exe")
            candidates.append(directory / "Programs" / "CMake" / "bin" / "cmake.exe")
            candidates.extend(
                sorted(
                    directory.glob(
                        "Microsoft Visual Studio/*/*/Common7/IDE/CommonExtensions/"
                        "Microsoft/CMake/CMake/bin/cmake.exe"
                    )
                )
            )
    return _dedupe_paths(candidates)


def _pyocd_candidates() -> list[Path]:
    name = "pyocd.exe" if sys.platform == "win32" else "pyocd"
    python_dir = Path(sys.executable).resolve().parent
    candidates = [python_dir / name, python_dir / "Scripts" / name]
    for base in (
        os.environ.get("APPDATA", ""),
        os.environ.get("LOCALAPPDATA", ""),
    ):
        if base:
            candidates.extend(sorted(Path(base).glob(f"Python*/Scripts/{name}")))
            candidates.extend(
                sorted(Path(base).glob(f"Programs/Python/Python*/Scripts/{name}"))
            )
    candidates.append(Path.home() / ".local" / "bin" / name)
    return _dedupe_paths(candidates)


def _unify_builder_candidates() -> list[Path]:
    home = Path.home()
    candidates: list[Path] = []
    for base in (
        home / ".vscode" / "extensions",
        home / ".vscode-insiders" / "extensions",
        home / ".cursor" / "extensions",
        home / ".vscode-server" / "extensions",
    ):
        candidates.extend(
            sorted(
                base.glob("cl.eide-*/res/tools/win32/unify_builder/unify_builder.exe")
            )
        )
    return _dedupe_paths(candidates)


def known_tool_candidates(key: str) -> list[Path]:
    if key == "uv4":
        home = Path.home()
        return _dedupe_paths(
            [
                *_keil_uv4_candidates(),
                Path(os.environ.get("LOCALAPPDATA", home / "AppData" / "Local"))
                / "Keil_v5"
                / "UV4"
                / "UV4.exe",
                Path("C:/Program Files (x86)/Keil_v5/UV4/UV4.exe"),
                Path("C:/Program Files/Keil_v5/UV4/UV4.exe"),
                Path("C:/Keil_v5/UV4/UV4.exe"),
            ]
        )
    if key == "iarbuild":
        return _iar_build_candidates()
    if key in {"gcc", "gdb"}:
        name = "arm-none-eabi-gcc.exe" if key == "gcc" else "arm-none-eabi-gdb.exe"
        return _gnu_arm_candidates(name)
    if key == "make":
        return _make_candidates()
    if key == "cmake":
        return _cmake_candidates()
    if key == "unify_builder":
        return _unify_builder_candidates()
    if key == "jlink":
        return _jlink_candidates("JLink.exe")
    if key == "jlink_gdb":
        return _jlink_candidates("JLinkGDBServerCL.exe")
    if key == "openocd":
        return _openocd_candidates()
    if key == "pyocd":
        return _pyocd_candidates()
    if key == "probe_rs":
        return [Path.home() / ".cargo" / "bin" / "probe-rs.exe"]
    return []


_TOOL_ENV_VARS = {
    "uv4": ("MCU_UV4", "KEIL_ROOT", "KEIL_PATH"),
    "iarbuild": ("MCU_BUILD_IAR", "IAR_ROOT", "EWARM_ROOT"),
    "gcc": ("MCU_GCC_ROOT", "GCC_ROOT", "ARM_GCC_ROOT"),
    "gdb": ("MCU_GCC_ROOT", "GCC_ROOT", "ARM_GCC_ROOT"),
    "make": ("MCU_MAKE", "MAKE_ROOT"),
    "cmake": ("MCU_CMAKE", "CMAKE_ROOT"),
    "openocd": ("MCU_OPENOCD", "OPENOCD_ROOT"),
    "jlink": ("JLINK_ROOT", "SEGGER_ROOT"),
    "jlink_gdb": ("JLINK_ROOT", "SEGGER_ROOT"),
    "probe_rs": ("PROBE_RS",),
}


def env_tool_candidates(key: str) -> list[Path]:
    """Explicit environment overrides, checked before PATH."""
    values = [
        os.environ.get(name, "")
        for name in _TOOL_ENV_VARS.get(key, ())
        if os.environ.get(name, "")
    ]
    if key == "uv4":
        return _dedupe_paths(
            [
                candidate
                for value in values
                for candidate in _keil_uv4_path_candidates(value)
            ]
        )
    if key == "iarbuild":
        return _dedupe_paths(
            [
                candidate
                for value in values
                for candidate in _iar_build_path_candidates(value)
            ]
        )
    if key in {"jlink", "jlink_gdb"}:
        executable = "JLink.exe" if key == "jlink" else "JLinkGDBServerCL.exe"
        candidates: list[Path] = []
        for value in values:
            path = _expand_path(value)
            if path is None:
                continue
            if path.name.casefold() == executable.casefold():
                candidates.append(path)
            else:
                candidates.extend(
                    [path / executable, *sorted(path.glob(f"JLink*/{executable}"))]
                )
        return _dedupe_paths(candidates)
    if key in {"gcc", "gdb"}:
        executable = (
            "arm-none-eabi-gcc.exe" if key == "gcc" else "arm-none-eabi-gdb.exe"
        )
        candidates = []
        for value in values:
            path = _expand_path(value)
            if path is None:
                continue
            candidates.append(
                path
                if path.name.casefold() == executable.casefold()
                else path / "bin" / executable
            )
        return _dedupe_paths(candidates)
    if key == "openocd":
        candidates = []
        for value in values:
            path = _expand_path(value)
            if path is None:
                continue
            candidates.extend(
                [path, path / "openocd.exe", path / "bin" / "openocd.exe"]
                if path.name.casefold() != "openocd.exe"
                else [path]
            )
        return _dedupe_paths(candidates)
    if key == "make":
        candidates = []
        for value in values:
            path = _expand_path(value)
            if path is None:
                continue
            candidates.extend(
                [path, path / "make.exe", path / "bin" / "make.exe"]
                if path.suffix.casefold() != ".exe"
                else [path]
            )
        return _dedupe_paths(candidates)
    if key == "cmake":
        candidates = []
        for value in values:
            path = _expand_path(value)
            if path is None:
                continue
            candidates.extend(
                [path, path / "cmake.exe", path / "bin" / "cmake.exe"]
                if path.name.casefold() != "cmake.exe"
                else [path]
            )
        return _dedupe_paths(candidates)
    if key == "probe_rs":
        candidates = []
        for value in values:
            path = _expand_path(value)
            if path is None:
                continue
            candidates.append(
                path
                if path.name.casefold() == "probe-rs.exe"
                else path / "probe-rs.exe"
            )
        return _dedupe_paths(candidates)
    return []


def tool_path(tools: dict, key: str, defaults: tuple[str, ...]) -> str | None:
    override = tools.get(key)
    if override is not None and (not isinstance(override, str) or not override.strip()):
        raise ValueError(f"tools.{key} 应为非空路径或命令名")
    if override:
        found = shutil.which(override, path=os.environ.get("PATH", os.defpath))
        if not found:
            return None
        resolved = Path(found).resolve()
        if key == "jlink" and any(
            part in resolved.as_posix().casefold() for part in ("/java/", "/jdk")
        ):
            return None
        return str(resolved)
    else:
        for candidate in env_tool_candidates(key):
            if candidate.is_file():
                return str(candidate.resolve())
        for name in defaults:
            found = shutil.which(name, path=os.environ.get("PATH", os.defpath))
            if found:
                resolved = Path(found).resolve()
                if key == "jlink" and any(
                    part in resolved.as_posix().casefold()
                    for part in ("/java/", "/jdk")
                ):
                    continue
                return str(resolved)
    for candidate in known_tool_candidates(key):
        if candidate.is_file():
            return str(candidate.resolve())
    return None


def diagnose_environment(tools: dict) -> dict:
    native = {key: tool_path(tools, key, names) for key, names in NATIVE_TOOLS.items()}
    missing = [key for key, value in native.items() if not value]
    return {
        "python": {"executable": sys.executable, "version": sys.version.split()[0]},
        "native_tools": native,
        "missing_tools": missing,
        "hint": (
            "只请用户提供当前任务实际需要的工具完整路径，并用 workflow tool --name <key> "
            "--path <path> 登记到 mcustudio.json；不要递归搜索磁盘。"
            if missing
            else ""
        ),
        "python_modules": {
            package: {
                "module": name,
                "discoverable": importlib.util.find_spec(name) is not None,
            }
            for package, name in OPTIONAL_MODULES.items()
        },
    }


def _hidden_kwargs() -> dict:
    if sys.platform != "win32":
        return {}
    startupinfo = subprocess.STARTUPINFO()
    startupinfo.dwFlags |= subprocess.STARTF_USESHOWWINDOW
    startupinfo.wShowWindow = getattr(subprocess, "SW_HIDE", 0)
    return {
        "creationflags": getattr(subprocess, "CREATE_NO_WINDOW", 0),
        "startupinfo": startupinfo,
    }


def parse_pyocd_probes(output: str) -> list[dict]:
    probes = []
    for line in output.splitlines():
        parts = [
            part.strip() for part in re.split(r"\s{2,}", line.strip()) if part.strip()
        ]
        if (
            len(parts) < 3
            or not parts[0].isdigit()
            or not re.fullmatch(r"[0-9A-Fa-f]{16,}", parts[2])
        ):
            continue
        probes.append(
            {
                "id": parts[2],
                "board": parts[1],
                "target": parts[3] if len(parts) > 3 else "",
            }
        )
    return probes


def detect_pyocd_probes(timeout: int = 8) -> dict:
    if importlib.util.find_spec("pyocd") is None:
        return {"available": False, "probes": [], "error": "pyocd 模块未安装"}
    try:
        proc = subprocess.run(
            [sys.executable, "-m", "pyocd", "list", "-p"],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
            **_hidden_kwargs(),
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        return {"available": False, "probes": [], "error": str(exc)}
    output = (proc.stdout or "") + (proc.stderr or "")
    if proc.returncode != 0 and "no available debug probes" not in output.casefold():
        return {
            "available": False,
            "probes": [],
            "error": output.strip()[-2000:] or f"pyocd list 退出码 {proc.returncode}",
        }
    return {
        "available": True,
        "probes": parse_pyocd_probes(output),
        "output": output.strip()[-4000:],
    }


def detect_serial_ports() -> dict:
    try:
        from serial.tools import list_ports  # type: ignore[import-not-found]
    except Exception as exc:  # pragma: no cover - 取决于本机安装
        return {"available": False, "ports": [], "error": str(exc)}
    ports = []
    for port in list_ports.comports():
        description = port.description or ""
        searchable = f"{description} {port.manufacturer or ''}".casefold()
        chip = next((name for name in SERIAL_PREFERRED_CHIPS if name in searchable), "")
        ports.append(
            {
                "port": port.device,
                "description": description,
                "chip": chip,
                "vid": f"{port.vid:04X}" if port.vid is not None else "",
                "pid": f"{port.pid:04X}" if port.pid is not None else "",
                "serial_number": port.serial_number or "",
            }
        )
    ports.sort(key=lambda item: item["port"])
    return {"available": True, "ports": ports}


def detect_hardware(enabled: bool = True) -> dict:
    if not enabled:
        return {"probes": [], "serial_ports": [], "skipped": True}
    probes = detect_pyocd_probes()
    serial = detect_serial_ports()
    return {
        "probes": probes.get("probes", []),
        "probe_error": probes.get("error"),
        "serial_ports": serial.get("ports", []),
        "serial_error": serial.get("error"),
    }


def find_pack(workspace: Path) -> Path | None:
    for root in (workspace, *workspace.parents):
        directory = root / "Packs" / "MDK"
        if directory.is_dir():
            packs = sorted(directory.glob("*.pack"))
            if packs:
                return packs[0]
    return None


def project_device(project: Path | None) -> str | None:
    if project is None or project.suffix.lower() not in {".uvproj", ".uvprojx"}:
        return None
    try:
        node = ET.parse(project).find(".//Device")
    except (OSError, ET.ParseError):
        return None
    return node.text.strip() if node is not None and node.text else None


def first_path(paths, config: dict, key: str = "project") -> Path | None:
    configured = config.get(key)
    if configured:
        return Path(str(configured))
    values = list(paths)
    return values[0] if len(values) == 1 else None


def find_makefile(workspace: Path) -> Path | None:
    for root, dirs, files in os.walk(workspace):
        dirs[:] = [name for name in dirs if name not in SKIP_DIRECTORIES]
        for name in ("Makefile", "makefile", "GNUmakefile"):
            if name in files:
                return Path(root) / name
    return None


def recommend_combination(
    projects: dict, config: dict, tools: dict, hardware: dict, workspace: Path
) -> dict:
    """按工程、工具和硬件选择一条可解释的最佳组合，并列出降级方案。"""
    available = {
        key: tool_path(tools, key, names) for key, names in NATIVE_TOOLS.items()
    }
    modules = {
        package: importlib.util.find_spec(module) is not None
        for package, module in OPTIONAL_MODULES.items()
    }
    gcc_project = first_path(projects.get("gcc", []), section(config, "gcc"))
    eide_project = first_path(projects.get("eide", []), section(config, "eide"))
    keil_project = first_path(projects.get("keil", []), section(config, "keil"))
    makefile = find_makefile(workspace)
    device = project_device(keil_project)
    pack = find_pack(workspace)
    probes = hardware.get("probes", [])
    cmsis = [
        probe
        for probe in probes
        if any(
            word in probe.get("board", "").casefold()
            for word in ("cmsis", "daplink", "dap")
        )
    ]
    jlink_ready = bool(available["jlink"] and available["jlink_gdb"])
    pyocd_ready = bool(modules.get("pyocd") and cmsis and device and pack)

    if keil_project and available["uv4"]:
        build = {
            "backend": "keil",
            "status": "ready",
            "reasons": ["发现原生 Keil .uvprojx，Keil 保真度最高"],
        }
    elif gcc_project and available["cmake"] and available["gcc"]:
        build = {
            "backend": "gcc",
            "status": "ready",
            "reasons": ["发现 CMake 工程，且 cmake 与 arm-none-eabi-gcc 可用"],
        }
    elif eide_project and available["unify_builder"]:
        build = {
            "backend": "eide",
            "status": "ready",
            "reasons": ["发现 EIDE 工程，且 unify_builder 可用"],
        }
    elif makefile and available["make"] and available["gcc"]:
        build = {
            "backend": "makefile",
            "status": "ready",
            "reasons": [
                "未发现 Keil/CMake/EIDE 主工程，但发现 Makefile 且 GNU make 与 GCC 可用"
            ],
        }
    else:
        build = {
            "backend": None,
            "status": "blocked",
            "reasons": ["未找到可自动驱动的构建入口或工具"],
        }

    if pyocd_ready:
        probe = {
            "backend": "pyocd",
            "status": "ready",
            "probe": cmsis[0]["id"],
            "target": device,
            "pack": str(pack),
            "reasons": ["CMSIS-DAP 探针、pyOCD、目标芯片与 CMSIS Pack 均已就绪"],
        }
    elif modules.get("pyocd") and device and pack:
        missing = (
            "未检测到 CMSIS-DAP 探针" if not cmsis else "缺少目标芯片或 CMSIS Pack"
        )
        probe = {
            "backend": "pyocd",
            "status": "blocked",
            "target": device,
            "pack": str(pack),
            "reasons": [missing, "连接探针后可走 pyOCD 烧录与 GDB 调试"],
        }
    elif jlink_ready:
        probe = {
            "backend": "jlink",
            "status": "ready",
            "reasons": ["检测到 J-Link 工具"],
        }
    elif available["openocd"]:
        probe = {"backend": "openocd", "status": "ready", "reasons": ["检测到 OpenOCD"]}
    elif available["probe_rs"]:
        probe = {
            "backend": "probe-rs",
            "status": "ready",
            "reasons": ["检测到 probe-rs"],
        }
    else:
        probe = {
            "backend": None,
            "status": "blocked",
            "reasons": ["没有可用的烧录/调试后端"],
        }

    ports = hardware.get("serial_ports", [])
    preferred = next((port for port in ports if port.get("chip")), None)
    if modules.get("pyserial") and len(ports) == 1:
        observe = {
            "backend": "serial",
            "status": "ready",
            "port": ports[0]["port"],
            "reasons": ["pyserial 可用，且只有一个串口"],
        }
    elif modules.get("pyserial") and preferred is not None:
        observe = {
            "backend": "serial",
            "status": "ready",
            "port": preferred["port"],
            "reasons": ["pyserial 可用，优先选择 USB-TTL 串口", "多串口环境需确认接线"],
        }
    elif modules.get("pyserial") and ports:
        observe = {
            "backend": "serial",
            "status": "blocked",
            "port": None,
            "reasons": ["检测到多个串口，无法自动判断目标 USART 串口，请显式指定"],
        }
    elif modules.get("pyserial"):
        observe = {
            "backend": "serial",
            "status": "blocked",
            "port": None,
            "reasons": ["未检测到串口"],
        }
    else:
        observe = {
            "backend": "serial",
            "status": "blocked",
            "port": None,
            "reasons": ["pyserial 未安装"],
        }

    alternatives = []
    if available["uv4"]:
        alternatives.append(
            {
                "build": "keil",
                "flash": "keil",
                "debug": "keil-gui",
                "status": "manual",
                "reasons": ["Keil 原生调试可人工交互，但难以批量取证"],
            }
        )
    if jlink_ready:
        alternatives.append(
            {
                "build": build["backend"],
                "flash": "jlink",
                "debug": "jlink-gdb",
                "status": "ready",
                "reasons": ["J-Link 工具可用"],
            }
        )
    if available["openocd"]:
        alternatives.append(
            {
                "build": build["backend"],
                "flash": "openocd",
                "debug": "openocd-gdb",
                "status": "ready",
                "reasons": ["OpenOCD 可用"],
            }
        )
    if makefile and available["make"] and available["gcc"]:
        alternatives.append(
            {
                "build": "makefile",
                "flash": probe["backend"],
                "debug": probe["backend"],
                "status": "ready",
                "reasons": ["可直接使用 GCC/Makefile"],
            }
        )

    upgrade = []
    if not modules.get("pyocd"):
        upgrade.append(
            {
                "missing": "pyocd",
                "command": "python -m pip install pyocd",
                "unlocks": "CMSIS-DAP 烧录与 GDB 调试",
            }
        )
    if not modules.get("pyserial"):
        upgrade.append(
            {
                "missing": "pyserial",
                "command": "python -m pip install pyserial",
                "unlocks": "串口验证",
            }
        )
    if not available["uv4"] and gcc_project:
        upgrade.append(
            {"missing": "Keil UV4", "manual": True, "unlocks": "原生 Keil 构建与调试"}
        )
    if not pack:
        upgrade.append(
            {
                "missing": "CMSIS Pack",
                "manual": True,
                "unlocks": "pyOCD 目标 Flash 算法",
            }
        )
    if not cmsis and modules.get("pyocd"):
        upgrade.append(
            {"missing": "CMSIS-DAP 探针", "manual": True, "unlocks": "烧录与调试"}
        )

    return {
        "build": build,
        "flash": probe,
        "debug": probe,
        "observe": observe,
        "alternatives": alternatives,
        "upgrade": upgrade,
        "context": {
            "device": device,
            "pack": str(pack) if pack else None,
            "probes": probes,
            "serial_ports": ports,
        },
    }


def find_legacy_eide(workspace: Path) -> list[Path]:
    """Return projects that still use the legacy .eide/eide.json format."""
    projects: set[Path] = set()
    for path in workspace.rglob(".eide/eide.json"):
        if path.with_name("eide.yml").is_file():
            continue
        if any(part in SKIP_DIRECTORIES for part in path.parts):
            continue
        projects.add(path.parent.parent)
    return sorted(projects)


def legacy_eide_hints(workspace: Path) -> list[dict]:
    projects = find_legacy_eide(workspace)
    if not projects:
        return []
    return [
        {
            "code": "eide_legacy_json",
            "paths": [str(path) for path in projects],
            "message": "检测到旧版 .eide/eide.json；请用 VS Code 打开工程，EIDE 扩展会自动升级为 .eide/eide.yml，然后继续。",
        }
    ]


def discover(workspace: Path) -> tuple[dict, list[Path]]:
    projects = {backend: set() for backend in BUILD_BACKENDS}
    artifacts = []
    for root, dirs, files in os.walk(workspace):
        dirs[:] = [name for name in dirs if name not in SKIP_DIRECTORIES]
        directory = Path(root)
        for name in files:
            path = directory / name
            suffix = path.suffix.lower()
            if suffix in (".uvproj", ".uvprojx"):
                projects["keil"].add(path)
            elif name == "CMakeLists.txt":
                projects["gcc"].add(directory)
            elif name == "eide.yml" and directory.name == ".eide":
                projects["eide"].add(directory.parent)
            elif suffix in ARTIFACT_SUFFIXES:
                artifacts.append(path)
    return {backend: sorted(paths) for backend, paths in projects.items()}, sorted(
        artifacts
    )


def choose(explicit, configured, candidates):
    desired = explicit or configured
    if desired and desired != "auto":
        return desired
    return candidates[0] if len(candidates) == 1 else None


def under(root: Path, value) -> Path:
    return (root / str(value)).resolve()


class Step:
    def __init__(self, stage: str, cwd: Path, backend: str | None, candidates):
        self.cwd = cwd
        self.data = {
            "stage": stage,
            "backend": backend,
            "status": "blocked",
            "candidates": candidates,
            "requires": [],
            "commands": [],
        }

    def need(self, message: str):
        self.data["requires"].append(message)

    def tool(self, tools: dict, key: str, *defaults: str) -> str | None:
        found = tool_path(tools, key, defaults)
        if found is None:
            self.need(
                f"需要可执行程序：{tools.get(key) or ' / '.join(defaults)}（workflow.tools.{key}）"
            )
        return found

    def file(self, path: Path, label: str) -> bool:
        if path.is_file():
            return True
        self.need(f"缺少{label}：{path}")
        return False

    def command(
        self, tool: str | None, *args, cwd: Path | None = None, background=False
    ):
        if tool and not self.data["requires"]:
            self.data["commands"].append(
                {
                    "argv": [tool, *map(str, args)],
                    "cwd": str(cwd or self.cwd),
                    "background": background,
                }
            )

    def payload(self) -> dict:
        if self.data["commands"] and not self.data["requires"]:
            self.data["status"] = "ready"
        elif self.data["requires"]:
            self.data["commands"] = []
        return self.data


def plan_cmake(step, args, params, tools, project):
    preset = args.build_profile or params.get("preset")
    manifests = [
        read_object(project / name)
        for name in ("CMakePresets.json", "CMakeUserPresets.json")
    ]
    build_presets = {
        entry["name"]: entry
        for manifest in manifests
        for entry in manifest.get("buildPresets", [])
        if not entry.get("hidden")
    }
    configure_presets = {
        entry["name"]
        for manifest in manifests
        for entry in manifest.get("configurePresets", [])
        if not entry.get("hidden")
    }
    if not preset:
        choices = sorted(set(build_presets) | configure_presets)
        preset = choices[0] if len(choices) == 1 else None
        step.data["profile_candidates"] = choices
    exe = step.tool(tools, "cmake", "cmake")
    if preset in build_presets:
        configure = build_presets[preset].get("configurePreset")
        if configure:
            step.command(exe, "--preset", configure, cwd=project)
        step.command(exe, "--build", "--preset", preset, cwd=project)
    elif preset in configure_presets and params.get("build_dir"):
        step.command(exe, "--preset", preset, cwd=project)
        step.command(exe, "--build", under(project, params["build_dir"]), cwd=project)
    else:
        step.need(
            "指定 CMake Build Preset，或提供 Configure Preset 和对应的 workflow.gcc.build_dir"
        )


def plan_build(args, config, tools, projects) -> dict:
    available = [
        name
        for name, paths in projects.items()
        if paths or section(config, name).get("project")
    ]
    if args.project:
        project = under(args.workspace, args.project)
        inferred = []
        if project.suffix.lower() in {".uvproj", ".uvprojx"}:
            inferred.append("keil")
        if (project / "CMakeLists.txt").is_file():
            inferred.append("gcc")
        if (project / ".eide" / "eide.yml").is_file():
            inferred.append("eide")
        available = inferred or available
    selected = choose(args.build_backend, config.get("build_backend"), available)
    candidates = {
        name: list(map(str, paths)) for name, paths in projects.items() if paths
    }
    step = Step("build", args.workspace, selected, candidates)
    if not selected:
        if available:
            step.need(f"指定 --build-backend（可选：{'、'.join(available)}）")
        else:
            step.need(
                "未发现 Keil、CMake/GCC 或 EIDE 工程；本命令的工程发现与构建建议只覆盖这三类。"
                "IAR 工程加载 iar Skill，原生 Makefile 加载 makefile Skill，PlatformIO 和 ESP-IDF 加载各自 Skill；"
                "确认受支持的工程入口后再用 --project 指定"
            )
        return step.payload()
    if selected not in BUILD_BACKENDS:
        raise ValueError(f"未知构建后端：{selected}")
    params = section(config, selected)
    paths = projects[selected]
    value = args.project or params.get("project")
    project = (
        under(args.workspace, value)
        if value
        else (paths[0] if len(paths) == 1 else None)
    )
    if project is None:
        step.need("指定唯一构建工程 --project")
        return step.payload()
    if selected == "keil":
        if step.file(project, "Keil 工程"):
            target = args.build_profile or params.get("target")
            if not target:
                targets = [
                    node.text
                    for node in ET.parse(project).findall(".//TargetName")
                    if node.text
                ]
                if len(targets) != 1:
                    step.data["profile_candidates"] = targets
                    step.need(
                        "指定唯一 Keil Target（--build-profile 或 workflow.keil.target）"
                    )
                else:
                    target = targets[0]
            argv = ["-b", project, "-j0"]
            if target:
                argv.extend(["-t", target])
            step.command(
                step.tool(tools, "uv4", "UV4.exe", "UV4"), *argv, cwd=project.parent
            )
    elif selected == "gcc":
        if step.file(project / "CMakeLists.txt", "CMake 工程"):
            plan_cmake(step, args, params, tools, project)
    elif step.file(project / ".eide" / "eide.yml", "EIDE 工程"):
        profile = args.build_profile or params.get("config")
        configured = params.get("params_file")
        paths = sorted((project / "build").rglob("builder.params"))
        if profile:
            paths = [
                path
                for path in paths
                if path.parent.name.casefold() == str(profile).casefold()
            ]
        builder_params = (
            under(project, configured)
            if configured
            else (paths[0] if len(paths) == 1 else None)
        )
        if not builder_params:
            step.need(
                "在 EIDE 生成 builder.params 并指定 workflow.eide.params_file 或唯一构建配置"
            )
            step.data["parameters_candidates"] = list(map(str, paths))
        elif step.file(builder_params, "EIDE builder.params"):
            step.command(
                step.tool(tools, "unify_builder", "unify_builder", "unify_builder.exe"),
                "build",
                "--params-file",
                builder_params,
                cwd=project,
            )
    return step.payload()


def artifact_for(step: Step, explicit, configured, discovered, suffixes) -> Path | None:
    value = explicit or configured
    paths = [path for path in discovered if path.suffix.lower() in suffixes]
    path = under(step.cwd, value) if value else (paths[0] if len(paths) == 1 else None)
    if path is None:
        step.data["artifact_candidates"] = list(map(str, paths))
        step.need("提供此步骤的唯一产物路径")
    elif path.suffix.lower() not in suffixes:
        step.need(f"不支持的产物类型：{path.suffix}")
        return None
    elif not step.file(path, "产物"):
        return None
    return path


def openocd_options(step, params) -> list:
    items = (
        [params["board"]]
        if params.get("board")
        else [params.get("interface"), params.get("target")]
    )
    if any(not item for item in items):
        step.need("指定 OpenOCD board，或 interface 和 target")
        return []
    search = ["-s", under(step.cwd, params["search"])] if params.get("search") else []
    return [*search, *(value for item in items for value in ("-f", item))]


def probe_options(step, params) -> list:
    if not params.get("chip"):
        step.need("指定 workflow.probe-rs.chip")
    options = ["--non-interactive", "--chip", params.get("chip")]
    for key in ("protocol", "speed", "probe"):
        if params.get(key):
            options.extend([f"--{key}", params[key]])
    if params.get("connect_under_reset"):
        options.append("--connect-under-reset")
    return options


def jlink_options(step, params) -> list:
    if not params.get("device"):
        step.need("指定 workflow.jlink.device")
    return [
        "-device",
        params.get("device"),
        "-if",
        params.get("interface", "SWD"),
        "-speed",
        params.get("speed", 4000),
    ]


def pyocd_target_options(step, params) -> list:
    target = params.get("target")
    pack = params.get("pack")
    if not target:
        step.need("指定 workflow.pyocd.target（例如 PY32F072xB）")
    if not pack:
        step.need("指定 workflow.pyocd.pack（CMSIS DFP .pack 路径）")
    probe = params.get("probe")
    frequency = params.get("frequency")
    options = []
    if pack:
        options.extend(["--pack", str(pack)])
    if target:
        options.extend(["-t", str(target)])
    if probe:
        options.extend(["-u", str(probe)])
    if frequency:
        options.extend(["-f", str(frequency)])
    return options


def flash(step, args, config, params, tools, artifacts):
    selected = step.data["backend"]
    if selected == "jlink":
        script = params.get("command_file")
        if not script:
            step.need(
                "提供 workflow.jlink.command_file（含目标连接及烧录指令的 J-Link 命令文件）"
            )
        elif step.file(under(step.cwd, script), "J-Link 命令文件"):
            step.command(
                step.tool(tools, "jlink", "JLink.exe", "JLinkExe"),
                "-CommandFile",
                under(step.cwd, script),
            )
        return
    path = artifact_for(
        step, args.firmware, config.get("firmware"), artifacts, ARTIFACT_SUFFIXES
    )
    if path is None:
        return
    if selected == "pyocd":
        options = pyocd_target_options(step, params)
        step.command(sys.executable, "-m", "pyocd", "flash", *options, path)
        return
    address = params.get("address")
    if path.suffix.lower() == ".bin":
        try:
            if isinstance(address, bool):
                raise ValueError
            address = hex(int(str(address), 0))
        except (TypeError, ValueError):
            step.need("BIN 烧录需要合法的 address")
    if selected == "openocd":
        if any(c in path.as_posix() for c in "{}\n\r"):
            step.need("OpenOCD 产物路径不能含花括号或换行")
        extra = f" {address}" if path.suffix.lower() == ".bin" else ""
        step.command(
            step.tool(tools, "openocd", "openocd"),
            *openocd_options(step, params),
            "-c",
            f"program {{{path.as_posix()}}} verify reset exit{extra}",
        )
        return
    fmt = {".elf": "elf", ".axf": "elf", ".hex": "hex", ".bin": "bin"}[
        path.suffix.lower()
    ]
    base = ["--base-address", address] if fmt == "bin" else []
    step.command(
        step.tool(tools, "probe_rs", "probe-rs"),
        "download",
        *probe_options(step, params),
        "--binary-format",
        fmt,
        *base,
        path,
    )


def debug(step, path, params, tools):
    selected = step.data["backend"]
    port = int(params.get("gdb_port", 3333 if selected == "openocd" else 2331))
    if not 1 <= port <= 65535:
        raise ValueError("gdb_port 应在 1–65535 范围内")
    if selected == "pyocd":
        options = pyocd_target_options(step, params)
        step.command(
            sys.executable,
            "-m",
            "pyocd",
            "gdbserver",
            *options,
            "-p",
            port,
            "--elf",
            path,
            background=True,
        )
    elif selected == "jlink":
        step.command(
            step.tool(
                tools, "jlink_gdb", "JLinkGDBServerCL.exe", "JLinkGDBServerCLExe"
            ),
            *jlink_options(step, params),
            "-port",
            port,
            "-LocalhostOnly",
            "-singlerun",
            background=True,
        )
    elif selected == "openocd":
        step.command(
            step.tool(tools, "openocd", "openocd"),
            *openocd_options(step, params),
            "-c",
            f"gdb_port {port}",
            background=True,
        )
    else:
        step.command(
            step.tool(tools, "probe_rs", "probe-rs"),
            "gdb",
            *probe_options(step, params),
            "--gdb-connection-string",
            f"localhost:{port}",
            background=True,
        )
    step.command(
        step.tool(tools, "gdb", "arm-none-eabi-gdb"),
        path,
        "-ex",
        f"target extended-remote localhost:{port}",
    )


def observe(step, args, config, params, tools, artifacts):
    selected = step.data["backend"]
    if selected == "pyocd":
        step.need("pyOCD 不提供串口/RTT 观察；请使用 serial Skill 或配置独立串口")
    elif selected == "probe-rs":
        path = artifact_for(
            step, args.elf, config.get("elf"), artifacts, {".elf", ".axf"}
        )
        step.command(
            step.tool(tools, "probe_rs", "probe-rs"),
            "attach",
            *probe_options(step, params),
            path,
        )
    elif selected == "jlink":
        command = params.get("observe_argv")
        if (
            not isinstance(command, list)
            or not command
            or not all(isinstance(word, str) and word for word in command)
        ):
            step.need(
                "指定 workflow.jlink.observe_argv，包含 RTT/SWO 客户端程序和连接参数"
            )
        else:
            step.command(step.tool({}, "observe_argv", command[0]), *command[1:])
    else:
        step.command(
            step.tool(tools, "openocd", "openocd"),
            *openocd_options(step, params),
            "-c",
            "init; reset halt; arm semihosting enable; resume",
        )


def plan_probe(stage, args, config, tools, artifacts) -> dict:
    available = [name for name in PROBE_BACKENDS if section(config, name)]
    selected = choose(
        getattr(args, f"{stage}_backend"), config.get(f"{stage}_backend"), available
    )
    step = Step(stage, args.workspace, selected, available or list(PROBE_BACKENDS))
    if not selected:
        step.need(f"指定 --{stage}-backend 或配置唯一的硬件后端")
        return step.payload()
    if selected not in PROBE_BACKENDS:
        raise ValueError(f"未知硬件后端：{selected}")
    params = section(config, selected)
    if stage == "flash":
        flash(step, args, config, params, tools, artifacts)
    elif stage == "observe":
        observe(step, args, config, params, tools, artifacts)
    else:
        path = artifact_for(
            step, args.elf, config.get("elf"), artifacts, {".elf", ".axf"}
        )
        if path:
            debug(step, path, params, tools)
    return step.payload()


def main(argv=None) -> int:
    argv = sys.argv[1:] if argv is None else argv
    as_json = "--json" in argv
    action = "workflow"
    parser = Parser(description="只读工程规划、工具链诊断与组合推荐")
    parser.add_argument(
        "action", choices=("plan", "diagnose", "doctor", "recommend", "tool")
    )
    parser.add_argument("--workspace", type=Path, default=Path.cwd())
    parser.add_argument("--project", type=Path)
    parser.add_argument("--tool-config", type=Path, help="用户级工具路径 JSON 文件")
    parser.add_argument(
        "--name", choices=tuple(NATIVE_TOOLS), help="tool 动作要登记的工具名"
    )
    parser.add_argument("--path", help="tool 动作要登记的工具完整路径")
    parser.add_argument(
        "--build-profile", help="Keil Target、GCC Build Preset 或 EIDE 配置"
    )
    parser.add_argument("--firmware", type=Path)
    parser.add_argument("--elf", type=Path)
    parser.add_argument("--build-backend", choices=(*BUILD_BACKENDS, "auto"))
    parser.add_argument("--no-hardware", action="store_true", help="跳过探针和串口扫描")
    for stage in STAGES[1:]:
        parser.add_argument(f"--{stage}-backend", choices=(*PROBE_BACKENDS, "auto"))
    parser.add_argument("--json", action="store_true")
    try:
        args = parser.parse_args(argv)
        action = args.action
        args.workspace = args.workspace.resolve(strict=True)
        if not args.workspace.is_dir():
            raise ValueError("工作区应为目录")
        if action == "tool":
            if not args.name or not args.path:
                raise ValueError("tool 动作需要 --name 和 --path")
            payload = {
                "status": "ok",
                "action": action,
                "summary": f"已登记 {args.name} 路径",
                "details": remember_tool(args.workspace, args.name, args.path),
            }
            if as_json:
                sys.stdout.reconfigure(encoding="utf-8")
            print(json.dumps(payload, ensure_ascii=False, indent=2))
            return 0
        config = section(
            read_object(args.workspace / ".embeddedskills" / "config.json"),
            "workflow",
        )
        config_path = (
            args.tool_config or Path(__file__).resolve().parents[1] / "config.json"
        )
        if args.tool_config and not args.tool_config.is_file():
            raise ValueError(f"找不到工具配置：{args.tool_config}")
        tools = {
            **project_tool_paths(args.workspace),
            **section(read_object(config_path), "tools"),
        }
        projects, artifacts = discover(args.workspace)
        steps = [plan_build(args, config, tools, projects)]
        steps.extend(
            plan_probe(stage, args, config, tools, artifacts) for stage in STAGES[1:]
        )
        details = {
            "workspace": str(args.workspace),
            "projects": {
                name: list(map(str, paths)) for name, paths in projects.items()
            },
            "artifacts": list(map(str, artifacts)),
        }
        hints = legacy_eide_hints(args.workspace)
        if hints:
            details["hints"] = hints
        if action == "plan":
            details["steps"] = steps
        elif action == "diagnose":
            details["environment"] = diagnose_environment(tools)
            details["issues"] = [
                {
                    "stage": step["stage"],
                    "backend": step["backend"],
                    "suggestions": step["requires"],
                    "candidates": step["candidates"],
                }
                for step in steps
                if step["requires"]
            ]
        else:
            hardware = detect_hardware(not args.no_hardware)
            recommendation = recommend_combination(
                projects, config, tools, hardware, args.workspace
            )
            details["environment"] = diagnose_environment(tools)
            details["hardware"] = hardware
            details["recommendation"] = recommendation
        if action in ("doctor", "recommend"):
            recommendation = details["recommendation"]
            build = recommendation["build"].get("backend") or "未定"
            flash = recommendation["flash"].get("backend") or "未定"
            observe = recommendation["observe"].get("backend") or "未定"
            summary = f"推荐组合：{build} 构建 + {flash} 烧录/调试 + {observe} 观察"
        else:
            summary = "只读检查完成"
        payload = {
            "status": "ok",
            "action": action,
            "summary": summary,
            "details": details,
        }
    except (OSError, ValueError, TypeError, KeyError, ET.ParseError) as exc:
        payload = {
            "status": "error",
            "action": action,
            "summary": str(exc),
            "details": {},
            "error": {"code": "invalid_workflow_input", "message": str(exc)},
        }
    if as_json:
        sys.stdout.reconfigure(encoding="utf-8")
    print(json.dumps(payload, ensure_ascii=False, indent=2))
    return 0 if payload["status"] == "ok" else 1


if __name__ == "__main__":
    raise SystemExit(main())

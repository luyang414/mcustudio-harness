"""Native tool discovery shared by the standalone Keil and Workflow Skills.

Maintain keil/scripts/tool_discovery.py and copy it to firmware-workflow/scripts.
The vendor gate requires the two shipped copies to match.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import sys
from dataclasses import dataclass
from pathlib import Path


_UNINSTALL_CACHE: list[dict[str, str]] | None = None
_UNINSTALL_KEYS = (
    r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall",
    r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall",
)


def registry_read(hive: str, key: str, value: str) -> str:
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


def registry_subkeys(hive: str, key: str) -> list[str]:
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


def windows_uninstall_entries() -> list[dict[str, str]]:
    """Enumerate installed programs once; used only for vendor install roots."""
    global _UNINSTALL_CACHE
    if _UNINSTALL_CACHE is not None:
        return _UNINSTALL_CACHE
    entries: list[dict[str, str]] = []
    if sys.platform == "win32":
        for hive in ("HKLM", "HKCU"):
            for base in _UNINSTALL_KEYS:
                for name in registry_subkeys(hive, base):
                    key = f"{base}\\{name}"
                    display = registry_read(hive, key, "DisplayName")
                    if not display:
                        continue
                    entries.append(
                        {
                            "name": display,
                            "location": registry_read(hive, key, "InstallLocation"),
                            "icon": registry_read(hive, key, "DisplayIcon"),
                        }
                    )
    _UNINSTALL_CACHE = entries
    return entries


def expand_path(value: str) -> Path | None:
    text = os.path.expandvars(value.strip().strip('"'))
    return Path(text) if text else None


def uv4_path_candidates(value: str) -> list[Path]:
    """Turn a Keil MDK install root (usually the ARM directory) into UV4 candidates."""
    path = expand_path(value)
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


def uv4_install_candidates() -> list[Path]:
    values: list[str] = []
    for hive in ("HKLM", "HKCU"):
        for key in (
            r"SOFTWARE\WOW6432Node\Keil\Products\MDK",
            r"SOFTWARE\Keil\Products\MDK",
        ):
            for name in ("Path", "InstallPath"):
                value = registry_read(hive, key, name)
                if value:
                    values.append(value)
    for entry in windows_uninstall_entries():
        if re.search(r"Keil|uVision", entry["name"], re.IGNORECASE):
            if entry["icon"]:
                values.append(entry["icon"].split(",")[0])
            if entry["location"]:
                values.append(entry["location"])
    return [
        *(candidate for value in values for candidate in uv4_path_candidates(value)),
        Path(os.environ.get("LOCALAPPDATA", Path.home() / "AppData" / "Local")) / "Keil_v5" / "UV4" / "UV4.exe",
        Path("C:/Program Files (x86)/Keil_v5/UV4/UV4.exe"),
        Path("C:/Program Files/Keil_v5/UV4/UV4.exe"),
        Path("C:/Keil_v5/UV4/UV4.exe"),
        Path("C:/Keil_v5/ARM/UV4/UV4.exe"),
    ]


@dataclass(frozen=True)
class Uv4Resolution:
    path: str | None = None
    source: str = ""
    error: str = ""


def load_tool_paths(path: Path, *, required: bool = False) -> dict:
    if not required and not path.exists():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError) as exc:
        raise ValueError(f"无法读取工具配置 {path}: {exc}") from exc
    if not isinstance(data, dict) or not isinstance(data.get("tools", {}), dict):
        raise ValueError(f"{path} 的 tools 应为配置对象")
    return data.get("tools", {})


def project_config_path(workspace: Path) -> Path:
    root = workspace.resolve()
    target = root / "mcustudio.json"
    if target.is_symlink() or (target.exists() and (
        target.resolve().parent != root or target.stat().st_nlink != 1
    )):
        raise ValueError("mcustudio.json 不是工程根目录中的普通文件")
    return target


def resolve_uv4_settings(
    override: str | None, user_tools: dict, local_config: dict, project_tools: dict,
    *, user_source: str = "user",
) -> Uv4Resolution:
    if override is not None:
        return _resolve_uv4(override, "cli")
    for settings, key, source in (
        (user_tools, "uv4", f"{user_source}:tools.uv4"),
        (local_config, "uv4_exe", "config:uv4_exe"),
        (project_tools, "uv4", "project:tools.uv4"),
    ):
        if key in settings:
            return _resolve_uv4(settings[key], source)
    return _resolve_uv4()


def resolve_uv4(configured: str | None = None) -> str | None:
    return _resolve_uv4(configured, "cli" if configured is not None else "").path


def _resolve_uv4(configured=None, source: str = "") -> Uv4Resolution:
    path = os.environ.get("PATH", os.defpath)
    if source:
        field = "--uv4" if source == "cli" else source
        if not isinstance(configured, str) or not configured.strip() or "\0" in configured:
            return Uv4Resolution(source=source, error=f"{field} 应为非空路径或命令名")
        found = shutil.which(configured.strip(), path=path)
        if found:
            return Uv4Resolution(str(Path(found).resolve()), source)
        return Uv4Resolution(source=source, error=f"{field} 找不到可执行文件：{configured}")
    for variable in ("MCU_UV4", "KEIL_ROOT", "KEIL_PATH"):
        for candidate in uv4_path_candidates(os.environ.get(variable, "")):
            if candidate.is_file():
                return Uv4Resolution(str(candidate.resolve()), f"env:{variable}")
    for name in ("UV4.exe", "UV4"):
        found = shutil.which(name, path=path)
        if found:
            return Uv4Resolution(str(Path(found).resolve()), f"path:{name}")
    for candidate in uv4_install_candidates():
        if candidate.is_file():
            return Uv4Resolution(str(candidate.resolve()), "auto:install")
    return Uv4Resolution()

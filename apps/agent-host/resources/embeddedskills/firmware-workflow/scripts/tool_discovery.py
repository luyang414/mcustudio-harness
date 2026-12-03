"""Native tool discovery shared by the standalone Keil and Workflow Skills.

Maintain keil/scripts/tool_discovery.py and copy it to firmware-workflow/scripts.
The vendor gate requires the two shipped copies to match.
"""

from __future__ import annotations

import os
import re
import shutil
import sys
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


def resolve_uv4(configured: str | None = None) -> str | None:
    """Resolve configured UV4 strictly, or probe env, PATH and known installs."""
    path = os.environ.get("PATH", os.defpath)
    if configured is not None:
        found = shutil.which(configured, path=path)
        return str(Path(found).resolve()) if found else None
    for variable in ("MCU_UV4", "KEIL_ROOT", "KEIL_PATH"):
        for candidate in uv4_path_candidates(os.environ.get(variable, "")):
            if candidate.is_file():
                return str(candidate.resolve())
    for name in ("UV4.exe", "UV4"):
        found = shutil.which(name, path=path)
        if found:
            return str(Path(found).resolve())
    for candidate in uv4_install_candidates():
        if candidate.is_file():
            return str(candidate.resolve())
    return None

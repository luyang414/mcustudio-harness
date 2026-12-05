"""J-Link connection settings shared by the standalone J-Link and Workflow Skills.

Maintain jlink/scripts/jlink_connection.py and copy it to firmware-workflow/scripts.
"""


def project_sections(config: dict) -> tuple[dict, dict]:
    project = config.get("jlink", {})
    workflow = config.get("workflow") or {}
    legacy = workflow.get("jlink", {}) if isinstance(workflow, dict) else {}
    if not isinstance(project, dict) or not isinstance(legacy, dict):
        raise ValueError("jlink 与 workflow.jlink 应为配置对象")
    return project, legacy


def resolve_connection(
    key: str, override, project: dict, legacy: dict,
    *, local: dict | None = None, state: dict | None = None, default=None,
) -> tuple[str | int | None, str]:
    for value, source in (
        (override, "cli"),
        (project.get(key), f"project_config:{key}"),
        (legacy.get(key), f"project_config:workflow.jlink.{key}"),
        ((local or {}).get(key), f"config:{key}"),
        ((state or {}).get(key), f"state:{key}"),
        (default, "default"),
    ):
        if value is None or value == "":
            continue
        field = key if source != "cli" else {
            "serial_no": "--serial-no", "gdb_port": "--gdb-port", "rtt_telnet_port": "--rtt-port",
        }[key]
        if key == "serial_no":
            if type(value) in (int, str):
                serial_no = str(value).strip()
                if serial_no.isascii() and serial_no.isdecimal():
                    return serial_no, source
            raise ValueError(f"{source} ({field}) 应为数字序列号")
        if type(value) in (int, str):
            try:
                port = int(value)
            except ValueError:
                pass
            else:
                if 0 <= port <= 65535:
                    return port, source
        raise ValueError(f"{source} ({field}) 应为 0–65535 的整数")
    return None, ""

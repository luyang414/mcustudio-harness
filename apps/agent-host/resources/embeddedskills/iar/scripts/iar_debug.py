"""Run a bounded IAR C-SPY breakpoint capture with the selected EWARM configuration."""

import argparse
import json
from pathlib import Path
import re
import subprocess
from xml.etree.ElementTree import ParseError

from iar_project import inspect


MARKER = "MCUSTUDIO_CSPY_HIT "
DEBUG_SUFFIXES = {".out", ".elf", ".axf"}


def existing_file(path):
    resolved = path.resolve()
    if not resolved.is_file():
        raise ValueError(f"file not found: {path}")
    return resolved


def configuration(args):
    project = existing_file(args.project)
    report = inspect(project, args.configuration)
    selected = next(row for row in report["configurations"] if row["name"] == args.configuration)
    if selected["toolchain"] != "ARM":
        raise ValueError("expected an EWARM (ARM) configuration")
    if any(char in args.configuration for char in '/\\:*?"<>|'):
        raise ValueError("configuration name cannot be used to locate generated settings")
    prefix = project.parent / "settings" / f"{project.stem}.{args.configuration}"
    general = existing_file(Path(f"{prefix}.general.xcl"))
    driver = existing_file(Path(f"{prefix}.driver.xcl"))
    image = existing_file(args.debug_file)
    if image.suffix.lower() not in DEBUG_SUFFIXES or not image.stat().st_size:
        raise ValueError(f"expected a nonempty symbol file (.out/.elf/.axf): {image}")
    if selected["exe_directory"] and str(image) not in report["artifact_candidates"]:
        raise ValueError(f"symbol file is outside the selected configuration's output directory: {image}")
    if not args.cspybat.is_absolute() or args.cspybat.name.lower() != "cspybat.exe":
        raise ValueError("provide the absolute path to the selected IAR installation's CSpyBat.exe")
    return {
        "project": str(project), "configuration": args.configuration,
        "general_xcl": str(general), "driver_xcl": str(driver),
        "debug_file": str(image), "cspybat": str(existing_file(args.cspybat)),
    }


def failure(action, code, message, details):
    return {"status": "error", "action": action, "error": {"code": code, "message": message}, "details": details}, 1


def run_capture(args, details):
    macro = existing_file(args.macro)
    if macro.suffix.lower() != ".mac":
        raise ValueError(f"expected a C-SPY .mac file: {macro}")
    command = [
        details["cspybat"], "-f", details["general_xcl"], f"--debug_file={details['debug_file']}",
        "--macro", str(macro), "--timeout", str(args.timeout_ms), "--backend", "-f", details["driver_xcl"],
    ]
    details.update(command=command, may_download=True)
    try:
        completed = subprocess.run(
            command, cwd=Path(details["project"]).parent, capture_output=True, text=True,
            errors="replace", timeout=args.timeout_ms / 1000 + 15,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    except subprocess.TimeoutExpired:
        return failure("run", "debug_timeout", "CSpyBat exceeded the wrapper deadline", details)
    except OSError as error:
        return failure("run", "cspybat_launch_failed", str(error), details)
    details.update(returncode=completed.returncode, stdout=completed.stdout, stderr=completed.stderr)
    output = completed.stdout + "\n" + completed.stderr
    if re.search(r"^[ \t]*Execution time limit exceeded\b", output, re.IGNORECASE | re.MULTILINE):
        return failure("run", "debug_timeout", "CSpyBat reported an execution timeout", details)
    if completed.returncode != 0:
        return failure("run", "cspybat_failed", f"CSpyBat exited with {completed.returncode}", details)
    observations = [line[len(MARKER):].strip() for line in output.splitlines() if line.startswith(MARKER)]
    details["observations"] = [value for value in observations if value]
    if not details["observations"]:
        return failure("run", "breakpoint_not_observed", "CSpyBat returned without the expected breakpoint output", details)
    return {"status": "ok", "action": "run", "details": details}, 0


def timeout_ms(value):
    milliseconds = int(value)
    if not 1 <= milliseconds <= 120_000:
        raise argparse.ArgumentTypeError("timeout must be between 1 and 120000 ms")
    return milliseconds


def execute(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    actions = parser.add_subparsers(dest="action", required=True)
    for action in ("inspect", "run"):
        entry = actions.add_parser(action)
        entry.add_argument("--project", type=Path, required=True)
        entry.add_argument("--configuration", required=True)
        entry.add_argument("--debug-file", type=Path, required=True)
        entry.add_argument("--cspybat", type=Path, required=True)
        if action == "run":
            entry.add_argument("--download", action="store_true", required=True,
                               help="Acknowledge that starting C-SPY may download firmware, reset or stop the target")
            entry.add_argument("--macro", type=Path, required=True)
            entry.add_argument("--timeout-ms", type=timeout_ms, default=15000)
    args = parser.parse_args(argv)
    try:
        details = configuration(args)
        if args.action == "inspect":
            return {"status": "ok", "action": "inspect", "details": details}, 0
        return run_capture(args, details)
    except (OSError, ValueError, RuntimeError, ParseError) as error:
        return failure(args.action, "invalid_configuration", str(error), {})


if __name__ == "__main__":
    receipt, exit_code = execute()
    print(json.dumps(receipt, indent=2))
    raise SystemExit(exit_code)

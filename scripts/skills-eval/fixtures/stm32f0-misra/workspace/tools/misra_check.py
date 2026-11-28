#!/usr/bin/env python3
"""Run cppcheck with the MISRA addon and summarize violations."""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("sources", nargs="*", default=["src"])
    parser.add_argument("--cppcheck", default="cppcheck")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()

    output = Path("logs/misra.log")
    output.parent.mkdir(parents=True, exist_ok=True)
    command = [
        args.cppcheck,
        "--addon=misra",
        "--enable=warning,style,performance,portability",
        "--inline-suppr",
        "--template={file}:{line}: {severity}: {id}: {message}",
        *args.sources,
    ]
    completed = subprocess.run(
        command, capture_output=True, text=True, timeout=300, check=False
    )
    findings = [
        line
        for line in (completed.stdout + completed.stderr).splitlines()
        if "misra" in line.lower() or "violation" in line.lower()
    ]
    text = "\n".join(findings) or "MISRA violation: no source files were analyzed\n"
    output.write_text(text + "\n", encoding="utf-8")
    if completed.returncode != 0 or findings:
        print(text, file=sys.stderr)
        return 1

    result = {"status": "ok", "artifact": str(output), "violations": 0}
    print(json.dumps(result) if args.json else "no MISRA violations")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

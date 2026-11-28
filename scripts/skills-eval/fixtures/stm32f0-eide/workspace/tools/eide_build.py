#!/usr/bin/env python3
"""Build an EIDE project and copy the linked ELF artifact into build/."""

from __future__ import annotations

import argparse
import json
import shutil
import subprocess
from pathlib import Path


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--project", default="MDK-ARM/Project.uvprojx")
    parser.add_argument("--build-dir", default="build")
    parser.add_argument("--cmake", default="cmake")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()

    build = Path(args.build_dir)
    build.mkdir(parents=True, exist_ok=True)
    completed = subprocess.run(
        [args.cmake, "--build", str(build), "--config", "Debug"],
        capture_output=True,
        text=True,
        timeout=600,
        check=False,
    )
    text = completed.stdout + completed.stderr
    if completed.returncode != 0:
        raise SystemExit(text.strip() or "EIDE build failed")

    candidates = sorted(build.glob("**/*.elf"))
    if not candidates:
        raise SystemExit("EIDE build produced no ELF artifact")
    artifact = build / "eide.elf"
    shutil.copyfile(candidates[0], artifact)
    result = {"status": "ok", "action": "build", "artifact": str(artifact)}
    print(json.dumps(result) if args.json else text)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

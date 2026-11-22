"""Find a GNU make entry file and report literal hints without running make."""

import argparse
import json
from pathlib import Path
import re


ENTRY_NAMES = ("GNUmakefile", "makefile", "Makefile")
ASSIGNMENT = re.compile(
    r"(?:(?:export|override|private)\s+)*([a-zA-Z_][\w.-]*)\s*(?:::=|::=|:=|\?=|\+=|!=|=)\s*(.*)"
)
INCLUDE = re.compile(r"(?:-?include|sinclude)\s+(.+)")
RULE = re.compile(r"([^:=&]+?)(?:::|:)(?!=)(.*)")
LITERAL_TARGET = re.compile(r"[a-zA-Z0-9_][a-zA-Z0-9_./+-]*")


def entry_file(path):
    if path.is_file():
        return path
    if path.is_dir():
        for name in ENTRY_NAMES:
            entry = path / name
            if entry.is_file():
                return entry.resolve()
    raise ValueError(f"no GNU make entry file at {path}")


def logical_lines(text):
    pending = ""
    for line in text.splitlines():
        if not pending and line.startswith("\t"):
            # Skip continuations of recipes as well as their initial line.
            pending = "\t" if line.endswith("\\") else ""
            continue
        if pending == "\t":
            if not line.endswith("\\"):
                pending = ""
            continue
        if line.endswith("\\"):
            pending += line[:-1] + " "
            continue
        yield pending + line
        pending = ""


def inspect(path):
    entry = entry_file(path)
    targets = set()
    assignments = {}
    includes = []
    define_depth = 0
    for line in logical_lines(entry.read_text(encoding="utf-8-sig", errors="replace")):
        statement = re.split(r"(?<!\\)#", line, maxsplit=1)[0].strip()
        if re.match(r"(?:(?:override|export|private)\s+)*define\s", statement):
            define_depth += 1
            continue
        if define_depth:
            if statement == "endef":
                define_depth -= 1
            continue

        if match := ASSIGNMENT.fullmatch(statement):
            name, value = match.groups()
            assignments.setdefault(name, []).append(value)
        elif match := INCLUDE.fullmatch(statement):
            includes.append(match[1])
        elif match := RULE.fullmatch(statement):
            left, right = match.groups()
            names = right.split(";", 1)[0] if left.strip() == ".PHONY" else left
            if not ASSIGNMENT.fullmatch(right.strip()):
                targets.update(name for name in names.split() if LITERAL_TARGET.fullmatch(name))

    return {
        "makefile": str(entry),
        "analysis": "static_hints",
        "targets": sorted(targets),
        "assignments": assignments,
        "includes": includes,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("entry", type=Path, help="Project directory or explicit makefile")
    args = parser.parse_args()
    try:
        report = inspect(args.entry.resolve())
    except (OSError, ValueError, RuntimeError) as error:
        parser.exit(2, f"makefile_inspect: {error}\n")
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()

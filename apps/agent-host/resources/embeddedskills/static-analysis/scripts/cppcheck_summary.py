"""Count findings in a saved cppcheck XML v2 report."""

from __future__ import annotations

import argparse
import json
from collections import Counter
from pathlib import Path
from xml.etree import ElementTree


def summarize(path: Path) -> dict:
    root = ElementTree.parse(path).getroot()
    errors = root.find("errors")
    if root.tag != "results" or root.get("version") != "2" or errors is None:
        raise ValueError("expected cppcheck XML v2 with an errors element")
    tool = root.find("cppcheck")
    if tool is None or not tool.get("version"):
        raise ValueError("missing cppcheck tool version")

    by_severity: Counter[str] = Counter()
    by_id: Counter[str] = Counter()
    for finding in errors:
        severity, check_id = finding.get("severity"), finding.get("id")
        if finding.tag != "error" or not severity or not check_id:
            raise ValueError("invalid cppcheck finding without severity or check ID")
        by_severity[severity] += 1
        by_id[check_id] += 1
    return {
        "report": str(path.resolve()),
        "cppcheckVersion": tool.get("version"),
        "total": sum(by_id.values()),
        "bySeverity": dict(sorted(by_severity.items())),
        "byCheckId": dict(sorted(by_id.items())),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("xml", type=Path)
    args = parser.parse_args()
    try:
        report = summarize(args.xml)
    except (OSError, ValueError, ElementTree.ParseError) as exc:
        parser.exit(1, f"cppcheck-summary: {exc}\n")
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()

"""Summarize GNU linker maps and inspect ELF artifacts with GNU binutils."""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
from collections import defaultdict
from dataclasses import dataclass
from pathlib import Path


HEX = r"0x[0-9a-fA-F]+"
REGION = re.compile(rf"^\s*(\S+)\s+({HEX})\s+({HEX})(?:\s+\S+)?\s*$")
ADDRESSES = re.compile(rf"^\s+({HEX})\s+({HEX})(?:\s+load address\s+({HEX}))?\s*$")
OUTPUT_NAME = re.compile(r"^([.\w$][\w.$/-]*)(.*)$")
NON_RUNTIME = re.compile(r"^\.(?:z?debug|stab|comment|gnu\.attributes|ARM\.attributes|riscv\.attributes)")
SIZED_SYMBOL = re.compile(r"^([0-9a-fA-F]+)\s+([0-9a-fA-F]+)\s+(\S)\s+(.+)$")


@dataclass(frozen=True)
class Region:
    name: str
    origin: int
    length: int


def parse_map(path: Path) -> tuple[list[Region], list[dict]]:
    text = path.read_text(encoding="utf-8-sig", errors="replace")
    configuration, marker, layout = text.partition("Linker script and memory map")
    if not marker:
        raise ValueError(f"{path}: expected a GNU ld linker map")

    regions = []
    if "Memory Configuration" in configuration:
        for line in configuration.split("Memory Configuration", 1)[1].splitlines():
            match = REGION.fullmatch(line)
            if match and match[1] != "*default*":
                regions.append(Region(match[1], int(match[2], 16), int(match[3], 16)))

    sections = []
    lines = layout.splitlines()
    for index, line in enumerate(lines):
        if line.strip() == "Cross Reference Table":
            break
        match = OUTPUT_NAME.fullmatch(line)
        if not match:
            continue
        name, rest = match.groups()
        addresses = ADDRESSES.fullmatch(rest)
        if not rest.strip() and index + 1 < len(lines):
            addresses = ADDRESSES.fullmatch(lines[index + 1])
        if addresses:
            vma, size, lma = addresses.groups()
            sections.append({
                "name": name,
                "vma": int(vma, 16),
                "sizeBytes": int(size, 16),
                "explicitLma": int(lma, 16) if lma else None,
                "knownMetadata": bool(NON_RUNTIME.match(name)),
            })
    if not sections:
        raise ValueError(f"{path}: no GNU ld output-section rows found")
    return regions, sections


def covered_bytes(intervals: list[tuple[int, int]]) -> int:
    total = 0
    end = 0
    for start, stop in sorted(intervals):
        total += max(0, stop - max(start, end))
        end = max(end, stop)
    return total


def summarize_map(path: Path, supplied_regions: list[Region], threshold: float) -> dict:
    map_regions, sections = parse_map(path)
    regions = supplied_regions or map_regions
    if len({region.name for region in regions}) != len(regions):
        raise ValueError("region names must be unique")
    coverage = []
    for region in regions:
        limit = region.origin + region.length
        intervals = []
        for section in sections:
            start = max(region.origin, section["vma"])
            stop = min(limit, section["vma"] + section["sizeBytes"])
            if not section["knownMetadata"] and start < stop:
                intervals.append((start, stop))
        covered = covered_bytes(intervals)
        ratio = covered * 100 / region.length if region.length else None
        coverage.append({
            "name": region.name,
            "origin": region.origin,
            "lengthBytes": region.length,
            "coveredVmaBytes": covered,
            "coveredVmaPercent": ratio,
            "atOrAboveThreshold": ratio >= threshold if ratio is not None else None,
        })

    unmapped = []
    for section in sections:
        start = section["vma"]
        stop = start + section["sizeBytes"]
        if regions and stop > start and not section["knownMetadata"] and not any(
            region.origin <= start and stop <= region.origin + region.length for region in regions
        ):
            unmapped.append(section)
    return {
        "file": str(path.resolve()),
        "regionSource": "arguments" if supplied_regions else "gnu-ld-map" if map_regions else None,
        "thresholdPercent": threshold,
        "regions": coverage,
        "sections": sections,
        "sectionsOutsideOrCrossingRegions": unmapped,
    }


def compare_maps(before: dict, after: dict) -> dict:
    def section_sizes(report: dict) -> dict[str, int]:
        totals: dict[str, int] = defaultdict(int)
        for section in report["sections"]:
            if not section["knownMetadata"]:
                totals[section["name"]] += section["sizeBytes"]
        return totals

    old_sizes = section_sizes(before)
    new_sizes = section_sizes(after)
    changes = []
    for name in sorted(old_sizes.keys() | new_sizes.keys()):
        old, new = old_sizes.get(name, 0), new_sizes.get(name, 0)
        if old != new:
            changes.append({"name": name, "beforeBytes": old, "afterBytes": new, "deltaBytes": new - old})
    changes.sort(key=lambda item: -abs(item["deltaBytes"]))

    def region_key(region: dict) -> tuple:
        return region["name"], region["origin"], region["lengthBytes"]

    old_regions = {region_key(region): region["coveredVmaBytes"] for region in before["regions"]}
    new_regions = {region_key(region): region["coveredVmaBytes"] for region in after["regions"]}
    return {
        "before": before["file"],
        "after": after["file"],
        "sectionSizeChanges": changes,
        "regionVmaChanges": [
            {"name": name, "origin": origin, "lengthBytes": length,
             "deltaBytes": new_regions[(name, origin, length)] - old_regions[(name, origin, length)]}
            for name, origin, length in sorted(old_regions.keys() & new_regions.keys())
        ],
        "beforeOnlyRegions": sorted(old_regions.keys() - new_regions.keys()),
        "afterOnlyRegions": sorted(new_regions.keys() - old_regions.keys()),
    }


def run_binutil(executable: str, *arguments: str) -> subprocess.CompletedProcess[str]:
    result = subprocess.run(
        [executable, *arguments], capture_output=True, text=True, encoding="utf-8",
        errors="replace", timeout=30, env={**os.environ, "LC_ALL": "C"},
    )
    if result.returncode:
        raise ValueError(f"{executable} exited with {result.returncode}: {result.stderr.strip()}")
    return result


def analyze_elf(path: Path, readelf: str, nm: str, top: int) -> dict:
    artifact = str(path.resolve(strict=True))
    with path.open("rb") as source:
        if source.read(4) != b"\x7fELF":
            raise ValueError(f"{artifact}: expected an ELF file")
    sections = run_binutil(readelf, "-W", "-S", artifact)
    headers = run_binutil(readelf, "-W", "-l", artifact)
    segments = []
    for line in headers.stdout.splitlines():
        columns = line.split()
        if columns and columns[0] == "LOAD" and len(columns) >= 8:
            offset, vma, paddr, file_size, memory_size = (int(value, 16) for value in columns[1:6])
            segments.append({
                "fileOffset": offset, "vma": vma, "paddr": paddr,
                "fileBytes": file_size, "memoryBytes": memory_size,
                "flags": "".join(columns[6:-1]),
            })
    symbol_output = run_binutil(nm, "--print-size", "--size-sort", "--radix=x", "--defined-only", "--demangle", artifact)
    symbols = []
    for line in symbol_output.stdout.splitlines():
        match = SIZED_SYMBOL.fullmatch(line)
        if match:
            symbols.append({
                "address": int(match[1], 16), "sizeBytes": int(match[2], 16),
                "type": match[3], "name": match[4],
            })
    symbols.sort(key=lambda symbol: (-symbol["sizeBytes"], symbol["address"], symbol["name"]))
    return {
        "file": artifact,
        "sectionHeaders": sections.stdout,
        "programHeaders": headers.stdout,
        "loadSegments": segments,
        "sizedSymbolCount": len(symbols),
        "topSymbols": symbols[:top],
        "toolMessages": [result.stderr.strip() for result in (sections, headers, symbol_output) if result.stderr.strip()],
    }


def scan(root: Path) -> dict:
    if not root.is_dir():
        raise ValueError(f"{root}: expected a directory")
    suffixes = {".map", ".elf", ".axf", ".out"}
    return {"directory": str(root.resolve()), "candidates": sorted(
        str(path.relative_to(root)) for path in root.rglob("*")
        if path.suffix.lower() in suffixes and path.is_file()
    )}


def parse_regions(values: list[list[str]]) -> list[Region]:
    result = []
    for name, address, size in values:
        origin, length = int(address, 0), int(size, 0)
        if origin < 0 or length <= 0:
            raise ValueError("region origin must be nonnegative and length must be positive")
        result.append(Region(name, origin, length))
    return result


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    subcommands = parser.add_subparsers(dest="action", required=True)
    subcommands.add_parser("scan").add_argument("directory", type=Path)
    for action in ("map", "compare"):
        subparser = subcommands.add_parser(action)
        subparser.add_argument("map", type=Path)
        if action == "compare":
            subparser.add_argument("after", type=Path)
        else:
            subparser.add_argument("--threshold", type=float, default=85)
            subparser.add_argument("--region", action="append", nargs=3, default=[],
                                   metavar=("NAME", "ORIGIN", "LENGTH"))
    elf_parser = subcommands.add_parser("elf")
    elf_parser.add_argument("elf", type=Path)
    elf_parser.add_argument("--readelf", default="arm-none-eabi-readelf")
    elf_parser.add_argument("--nm", default="arm-none-eabi-nm")
    elf_parser.add_argument("--top", type=int, default=20)
    args = parser.parse_args()
    try:
        if args.action == "scan":
            report = scan(args.directory)
        elif args.action == "elf":
            if args.top < 0:
                raise ValueError("--top must be nonnegative")
            report = analyze_elf(args.elf, args.readelf, args.nm, args.top)
        elif args.action == "map":
            if not 0 <= args.threshold <= 100:
                raise ValueError("--threshold must be between 0 and 100")
            report = summarize_map(args.map, parse_regions(args.region), args.threshold)
        else:
            report = compare_maps(summarize_map(args.map, [], 85), summarize_map(args.after, [], 85))
    except (OSError, ValueError, subprocess.TimeoutExpired) as exc:
        parser.exit(1, f"firmware-memory: {exc}\n")
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()

"""Report ESP-IDF's generated flash layout and hash the selected build's files."""

import argparse
import hashlib
import json
from pathlib import Path
import re


def unique_entries(pairs):
    entries = {}
    for key, value in pairs:
        if key in entries:
            raise ValueError(f"duplicate JSON key: {key}")
        entries[key] = value
    return entries


def read_document(path):
    try:
        result = json.loads(path.read_text(encoding="utf-8"), object_pairs_hook=unique_entries)
    except ValueError as error:
        raise ValueError(f"{path}: {error}") from error
    if not isinstance(result, dict):
        raise ValueError(f"expected a JSON object in {path}")
    return result


def text_field(document, field):
    value = document.get(field)
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"missing or invalid {field}")
    return value


def artifact_path(build, name):
    path = (build / name).resolve()
    if not path.is_relative_to(build):
        raise ValueError(f"artifact is outside the build directory: {name}")
    if not path.is_file():
        raise ValueError(f"artifact is missing: {path}")
    return path


def fingerprint(path):
    digest = hashlib.sha256()
    size = 0
    with path.open("rb") as source:
        for block in iter(lambda: source.read(1024 * 1024), b""):
            size += len(block)
            digest.update(block)
    if size == 0:
        raise ValueError(f"artifact is empty: {path}")
    return {"path": str(path), "bytes": size, "sha256": digest.hexdigest()}


def parse_offset(text):
    if re.fullmatch(r"0[xX][a-fA-F0-9]+", text):
        return int(text, 16)
    if re.fullmatch(r"[0-9]+", text):
        return int(text, 10)
    raise ValueError(f"invalid flash offset: {text}")


def inspect(project, build, target):
    description_path = build / "project_description.json"
    manifest_path = build / "flasher_args.json"
    description = read_document(description_path)
    manifest = read_document(manifest_path)

    for field, expected in (("project_path", project), ("build_dir", build)):
        actual = Path(text_field(description, field))
        if not actual.is_absolute() or actual.resolve() != expected:
            raise ValueError(f"{field} does not match selected path: {expected}")

    flash_options = manifest.get("extra_esptool_args")
    if not isinstance(flash_options, dict):
        raise ValueError("missing or invalid extra_esptool_args")
    project_target = text_field(description, "target")
    flash_chip = text_field(flash_options, "chip")
    if target != project_target or target != flash_chip:
        raise ValueError(
            f"target mismatch: selected {target}, project {project_target}, manifest {flash_chip}"
        )

    raw_images = manifest.get("flash_files")
    if not isinstance(raw_images, dict) or not raw_images:
        raise ValueError("missing or empty flash_files")
    write_args = manifest.get("write_flash_args")
    if not isinstance(write_args, list) or not all(isinstance(arg, str) for arg in write_args):
        raise ValueError("missing or invalid write_flash_args")

    app_elf = artifact_path(build, text_field(description, "app_elf"))
    app_bin = artifact_path(build, text_field(description, "app_bin"))
    locations = [
        (parse_offset(raw_offset), artifact_path(build, text_field(raw_images, raw_offset)))
        for raw_offset in raw_images
    ]
    if app_bin not in {path for _, path in locations}:
        raise ValueError("application binary is missing from flash_files")

    images = []
    previous_end = 0
    for offset, path in sorted(locations, key=lambda item: item[0]):
        if offset < previous_end:
            raise ValueError(f"overlapping flash images at {hex(offset)}")
        image = fingerprint(path)
        images.append({"offset": hex(offset), **image})
        previous_end = offset + image["bytes"]

    return {
        "project_dir": str(project),
        "build_dir": str(build),
        "target": target,
        "project_description": str(description_path),
        "flash_manifest": str(manifest_path),
        "app_elf": fingerprint(app_elf),
        "flash_files": images,
        "write_flash_args": write_args,
        "extra_esptool_args": flash_options,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--project-dir", type=Path, required=True)
    parser.add_argument("--build-dir", type=Path, default=Path("build"), help="Relative to project, or absolute")
    parser.add_argument("--target", required=True, help="Expected IDF target, e.g. esp32c3")
    args = parser.parse_args()
    try:
        project = args.project_dir.resolve()
        if not project.is_dir():
            raise ValueError(f"project directory is missing: {project}")
        report = inspect(project, (project / args.build_dir).resolve(), args.target)
    except (OSError, ValueError, RuntimeError) as error:
        parser.exit(2, f"idf_artifacts: {error}\n")
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()

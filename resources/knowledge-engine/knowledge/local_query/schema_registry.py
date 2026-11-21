"""Local Schema registry for the mcu-kb-local-query/0.1 contract.

The published contract uses relative references to the field and hardware
schemas that live next to it in ``docs/mcu-studio/design``.  A distribution
resolves those references from a local registry; nothing is fetched.
"""
from __future__ import annotations

import json
from pathlib import Path

import jsonschema
from referencing import Registry, Resource
from referencing.jsonschema import DRAFT202012

DESIGN = Path(__file__).resolve().parents[2] / "docs/mcu-studio/design"
QUERY_SCHEMA = "知识库本机查询.schema.json"
FIELD_SCHEMA = "知识库字段设计-PY32F072E.schema.json"
HARDWARE_SCHEMA = "知识库字段设计-PY32F072E.hardware.schema.json"
SCHEMA_NAMES = (QUERY_SCHEMA, FIELD_SCHEMA, HARDWARE_SCHEMA)


class SchemaRegistry:
    """Loads the three local schemas and validates against any definition."""

    def __init__(self, directory: Path | None = None, *, series: bool = False):
        self.directory = Path(directory) if directory else DESIGN
        self.documents = {}
        for name in SCHEMA_NAMES:
            self.documents[name] = json.loads((self.directory / name).read_bytes())
        if series:
            # Public v0.4 releases use the documented SDK tree fingerprint.
            # The frozen evaluator hashes its own schemas for legacy identity.
            sdk = self.documents[FIELD_SCHEMA]["$defs"]["SdkRef"]
            sdk["properties"]["content_fingerprint"]["pattern"] = r"^sha256-tree-v1:[a-f0-9]{64}$"
        self.registry = Registry().with_resources([
            (name, Resource.from_contents(document, default_specification=DRAFT202012))
            for name, document in self.documents.items()
        ])

    def validator(self, definition: str | None = None, schema: str = QUERY_SCHEMA):
        document = self.documents[schema]
        if definition:
            document = {
                "$schema": document["$schema"],
                "$defs": document["$defs"],
                "$ref": "#/$defs/" + definition,
            }
        return jsonschema.Draft202012Validator(document, registry=self.registry)

    def errors(self, value, definition: str | None = None, schema: str = QUERY_SCHEMA):
        found = self.validator(definition, schema).iter_errors(value)
        return [f"{list(error.path)}: {error.message}" for error in found]

    def check(self, value, definition: str | None = None, schema: str = QUERY_SCHEMA):
        errors = self.errors(value, definition, schema)
        if errors:
            raise ContractSchemaError(errors[0], errors)
        return value


class ContractSchemaError(ValueError):
    def __init__(self, message: str, errors: list[str] | None = None):
        super().__init__(message)
        self.errors = errors or [message]


def load() -> SchemaRegistry:
    return SchemaRegistry()

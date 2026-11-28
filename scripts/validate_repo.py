#!/usr/bin/env python3
"""Dependency-free structural validation for the Cortex bootstrap repository."""
import json
import pathlib
import sys

root = pathlib.Path(__file__).resolve().parents[1]
errors = []
for path in sorted((root / "schemas").glob("*.json")):
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(value, dict):
            errors.append(f"{path.relative_to(root)}: top-level JSON value must be an object")
    except (OSError, UnicodeError, json.JSONDecodeError) as exc:
        errors.append(f"{path.relative_to(root)}: {exc}")

for path in sorted(root.rglob("*")):
    if not path.is_file() or ".git" in path.parts or ".github" in path.parts:
        continue
    rel = path.relative_to(root).as_posix()
    if any(part in {".env", "secrets", "private", "vaults"} for part in path.parts):
        errors.append(f"{rel}: private/secret path is not permitted in the repository")
    try:
        data = path.read_bytes()
        text = data.decode("utf-8")
        if "\x00" in text:
            errors.append(f"{rel}: NUL byte found")
        if rel.endswith(".md") and len(text.splitlines()) > 500:
            errors.append(f"{rel}: markdown exceeds 500 lines")
    except (OSError, UnicodeError) as exc:
        errors.append(f"{rel}: not readable UTF-8 text: {exc}")

if errors:
    print("Repository validation failed:")
    print("\n".join(f"- {error}" for error in errors))
    sys.exit(1)
print("Repository structure and JSON syntax are valid.")

#!/usr/bin/env python3
"""Dependency-free structural validation for the Cortex bootstrap repository."""
import json
import pathlib
import re
import subprocess
import sys
from urllib.parse import unquote, urlsplit

root = pathlib.Path(__file__).resolve().parents[1]
errors = []
for path in sorted((root / "schemas").glob("*.json")):
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(value, dict):
            errors.append(f"{path.relative_to(root)}: top-level JSON value must be an object")
    except (OSError, UnicodeError, json.JSONDecodeError) as exc:
        errors.append(f"{path.relative_to(root)}: {exc}")

tracked = set(subprocess.check_output(
    ["git", "-C", str(root), "ls-files", "-z"], text=True
).split("\0")) - {""}
required = {"README.md", "LICENSE", "ROADMAP.md", "CHANGELOG.md", "CONTRIBUTING.md"}
errors.extend(f"{name}: missing required file" for name in sorted(required - tracked))
secret = re.compile(
    r"-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----"
    r"|\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}|AKIA[A-Z0-9]{16})\b"
)
for name in sorted(tracked):
    path = root / name
    if path.is_symlink():
        errors.append(f"{name}: symbolic links are unsupported")
        continue
    rel = path.relative_to(root).as_posix()
    if (path.name.startswith(".env") and path.name != ".env.example"
            or set(path.relative_to(root).parts) & {"secrets", "private", "vaults", "data"}):
        errors.append(f"{rel}: private/secret path is not permitted in the repository")
    try:
        data = path.read_bytes()
        text = data.decode("utf-8")
        if "\x00" in text:
            errors.append(f"{rel}: NUL byte found")
        if secret.search(text):
            errors.append(f"{rel}: potential credential signature")
        if path.suffix == ".py":
            compile(text, rel, "exec")
        if path.suffix == ".md":
            for link in re.findall(r"\]\(([^\s)]+)\)", text):
                url = urlsplit(link)
                if url.scheme or url.netloc or not url.path:
                    continue
                target = (path.parent / unquote(url.path)).resolve()
                if not target.is_relative_to(root):
                    errors.append(f"{rel}: local link escapes the repository")
                    continue
                key = target.relative_to(root).as_posix()
                if key not in tracked and not any(p.startswith(key + "/") for p in tracked):
                    errors.append(f"{rel}: unresolved local link {key}")
        if rel.endswith(".md") and len(text.splitlines()) > 500:
            errors.append(f"{rel}: markdown exceeds 500 lines")
    except (OSError, ValueError, SyntaxError) as exc:
        errors.append(f"{rel}: validation failed ({type(exc).__name__})")

if errors:
    print("Repository validation failed:")
    print("\n".join(f"- {error}" for error in errors))
    sys.exit(1)
print("Repository structure, links, JSON, Python syntax and credential signatures checked.")

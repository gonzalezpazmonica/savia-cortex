"""Run Cortex PR checks locally and in GitHub Actions."""
import argparse
import json
from pathlib import Path
import re
import subprocess
import sys

SUMMARY = "## Qué hace este PR (en lenguaje no técnico)"


def git(*args):
    return subprocess.check_output(["git", *args], text=True).strip()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--event", type=Path)
    source.add_argument("--body-file", type=Path)
    parser.add_argument("--base")
    args = parser.parse_args()
    if args.event:
        pr = json.loads(args.event.read_text(encoding="utf-8"))["pull_request"]
        base, head, body = pr["base"]["sha"], pr["head"]["sha"], pr["body"] or ""
    else:
        if not args.base:
            parser.error("--body-file requires --base")
        if git("status", "--porcelain"):
            raise ValueError("Local preflight requires a clean worktree")
        base, head = git("rev-parse", "--verify", "--end-of-options", args.base), git("rev-parse", "HEAD")
        git("merge-tree", "--write-tree", base, head)
        body = args.body_file.read_text(encoding="utf-8")

    span = f"{base}...{head}"
    git("diff", "--check", span)
    changed = git("diff", "--name-only", "-z", span).split("\0")
    release_paths = ("docs/specs/", "docs/contracts/", "docs/releases/", "src/")
    if any(path.startswith(release_paths) for path in changed) and "CHANGELOG.md" not in changed:
        raise ValueError("Spec, contract, release and runtime changes need a changelog entry")
    lines = body.strip().splitlines()
    if not lines or lines[0] != SUMMARY:
        raise ValueError(f"Start the PR description with {SUMMARY}")
    sections = re.split(r"^## ", "\n".join(lines[1:]), flags=re.MULTILINE)
    if not 100 <= len(sections[0].split()) <= 400:
        raise ValueError("The plain-language summary must contain 100–400 words")
    for heading in ("Verificación", "Riesgos y reversión"):
        if not any(section.startswith(heading + "\n") and section[len(heading):].strip()
                   for section in sections[1:]):
            raise ValueError(f"Add a nonempty section named {heading}")
    subprocess.run([sys.executable, "scripts/validate_repo.py"], check=True)
    print("Cortex PR preflight passed")


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, subprocess.CalledProcessError) as exc:
        sys.exit(f"PR preflight failed: {exc}")

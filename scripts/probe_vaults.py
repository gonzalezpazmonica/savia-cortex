"""Check an explicitly selected Vaults search CLI against synthetic projections."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import tempfile


def search(command, directory, environment):
    output = subprocess.run(
        [*command, "search", "readiness", "--path", str(directory), "--json"],
        env=environment, check=True, capture_output=True, text=True,
        # Only against a hang; the tests share this cap (docs/specs/test-deadlines.md).
        timeout=int(os.environ.get("CORTEX_TEST_HANG_MS") or 900_000) / 1000
    )
    hits = json.loads(output.stdout)
    if not isinstance(hits, list) or any(
        not isinstance(hit, dict) or not isinstance(hit.get("path"), str) for hit in hits
    ):
        raise ValueError("Unexpected Vaults JSON search format")
    return sorted(hit["path"] for hit in hits)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", nargs="+", help="Vaults executable, or node and a search.js path")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="cortex-vaults-probe-") as temporary:
        root = Path(temporary)
        environment = {
            "PATH": os.pathsep.join(os.get_exec_path()),
            "HOME": str(root),
            "XDG_CACHE_HOME": str(root / "cache"),
            "SAVIA_SEARCH_CACHE": str(root / "search-cache"),
        }
        first = root / "first"
        second = root / "second"
        first.mkdir()
        second.mkdir()
        source = first / "first.md"
        for path in (source, second / "second.md"):
            path.write_text("# Release readiness\n\nSynthetic evidence.\n", encoding="utf-8")

        before = [search(args.command, scope, environment) for scope in (first, second)]
        source.unlink()
        after = [search(args.command, scope, environment) for scope in (first, second)]
        result = {"before": before, "after": after}
        print(json.dumps(result))
        return 0 if before == [["first.md"], ["second.md"]] and after == [[], ["second.md"]] else 1


if __name__ == "__main__":
    raise SystemExit(main())

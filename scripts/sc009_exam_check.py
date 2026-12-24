#!/usr/bin/env python3
"""Recounts E-1 to E-5 of the SC-009 exam on its own: accepted documents and languages from the
question file, outcomes and hits from the raw results. Fails if it disagrees with the script.

    python3 scripts/sc009_exam_check.py <questions.jsonl> <results.json>
"""
import json
import sys
from fractions import Fraction

questions_path, results_path = sys.argv[1:3]
with open(questions_path, encoding="utf-8") as handle:
    questions = {item["id"]: item for item in map(json.loads, filter(str.strip, handle))}
with open(results_path, encoding="utf-8") as handle:
    results = json.load(handle)
rows = {row["id"]: row for row in results["rows"]}
if set(rows) != set(questions) or len(results["rows"]) != len(rows):
    sys.exit("the results do not hold each question exactly once")

known = [key for key, item in questions.items() if item["esperados"]]
none = [key for key, item in questions.items() if not item["esperados"]]


def hit(key, operation):
    return bool(set(rows[key][operation]["hits"][:5]) & set(questions[key]["esperados"]))


def own(language):
    return [key for key in known if questions[key].get("idioma", "es") == language]


def matched(key):
    return rows[key]["find"]["outcome"] == "matches"


first = sum(hit(key, "find") for key in known)
recount = {
    "E-1": (first, len(known), Fraction(first, len(known)) >= Fraction(7, 10)),
}
gain = first - sum(hit(key, "search") for key in known)
recount["E-2"] = (gain, len(known), Fraction(gain, len(known)) >= Fraction(2, 5))
silent = sum(not matched(key) for key in none)
recount["E-3"] = (silent, len(none), Fraction(silent, len(none)) >= Fraction(3, 5))
lost = sum(not matched(key) for key in known)
recount["E-4"] = (lost, len(known), Fraction(lost, len(known)) <= Fraction(1, 10))
for language in ("es", "en"):
    keys = own(language)
    good = sum(hit(key, "find") for key in keys)
    recount[f"E-5 {language}"] = (good, len(keys), Fraction(good, len(keys)) >= Fraction(3, 5))

for name, (count, of, passed) in recount.items():
    print(f"{name} {count}/{of} {'PASS' if passed else 'FAIL'}")
script = {m["id"]: (m["count"], m["of"], m["pass"]) for m in results["measures"]}
if script != recount:
    sys.exit(f"DISAGREES with the script: {script}")
print("agrees with the script")

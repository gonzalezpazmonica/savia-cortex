# Notes with a date to check them again

A price or a timetable written a year ago weighs as much as one from yesterday. A note can say until when it holds (`valid_until`, «vale hasta») or when to look at it again (`review_on`, «repasar el»). The date is a whole year-month-day of a day that exists. A note has one of the two, not both. Contract and limits: [SC-034](../specs/SC-034-review-dates.md) (proposed).

When the day comes, nothing is hidden, erased or set aside. The note is given as before, in the same order, with a fixed notice and the date, and the reads at the start of a session and of what waits for attention say how many notes wait and which. Cortex sends no message: it works it out when it is asked. A program that asks whether it may apply such a note, or one that rests on it, is told no ([conditions of use](conditions-of-use.md)). `valid_until` includes its last day; `review_on` is reached on its day. The day is the local one of the computer.

## Give a date

Every step leaves a proposal; only your yes applies it (`cortex proposals accept`). `review propose` fills in where it comes from and its key, so you only write what follows. The data below is made up.

```sh
# a new note with its date
echo '{"text": "el taller cobra 40 la hora", "valid_until": "2027-06-30"}' | cortex review propose --default
# a date for a note you already have (id and version from a search)
echo '{"record_id": "<id>", "expected_version": 1, "review_on": "2027-09-01"}' | cortex review propose --default
```

`cortex review suggest --default`, and `cortex ordenar buscar`, propose a `valid_until` for a note without one whose text writes a limit with a full date. They only propose, once for each note and date.

Over MCP, `cortex_propose_observe` and `cortex_propose_correct` take `valid_until` or `review_on` as optional fields, and `cortex_propose_review` gives or answers a date.

## When the day comes

`cortex review list --default` says which notes wait (`--all`: every note with a date). Answer with one of these, as above with `record_id` and `expected_version`:

- it still holds: `{"still_valid": true, "valid_until": "2028-06-30"}`, which also records when it was checked;
- it changed: propose the correction (add `text` and `reason`). The date does not pass to the new text: it is asked again, showing the last date you gave (the earliest, if it joins several notes), and `{"no_date": true}` says it needs none;
- stop using it: `{"set_aside": true}`. It can be recovered.

The form in the conversation does not decide these answers: say yes in the terminal.

## Copies and joins

`export-set` and `restore-set` carry the dates. The single file of `export` does not. Joining two databases stops if the one that comes in has dates.

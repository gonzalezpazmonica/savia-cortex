# SC-034: notes with a date to check them again

**Status:** PROPOSED. Implementation: `src/review.ts`; tests: `tests/review_dates.test.ts`. Use: [guide](../guides/review-dates.md).

## What changes

- A note may have one date: `valid_until` (the last day it holds) or `review_on` (the day to check it). Whole `YYYY-MM-DD` of a day that exists, or `INVALID_INPUT`.
- Dates and answers enter only as accepted proposals. The queue has a new operation, `review` (`still_valid`, `set_aside`, `no_date` or a new date); `observe` and `correct` take the optional date.
- New table `note_reviews`, insert only, without text. Database schema 11; proposal store 4 (numbers shared with SC-032 and SC-035).
- `search`, `find`, `get`, `list`, `start` and `context` add `date_warning: {code, date, notice}` to a note whose day came: `VALID_UNTIL_PASSED` or `REVIEW_DATE_REACHED`, with a fixed notice. Order and content do not change. `start` and what is due add `review: {total, items, omitted}` when some note waits, at most 20 items.
- A note set aside or withdrawn is never listed. After a correction the new version is listed as `corrected_ask_date` until a date or `no_date` is accepted.
- `cortex ordenar buscar` and `cortex review suggest` propose a `valid_until` from a date written in the text. It goes to the proposal queue, not to the tidy tray, whose cards hold no date.
- MCP: optional fields, the tool `cortex_propose_review`, and new schema versions of the tools whose replies or inputs grew.
- Copy in parts: a section `reviews`; a copy without it is still read. `check` reports `REVIEW_DATE_INVALID`. Joining two databases stops when the source has dates, saying so.

## Why

Only commitments expired. An old price was served with the same weight as a new one and nothing said its own date had passed.

## What is lost or limited

- A client that checks `schema_version` has to accept the new numbers. A program of before cannot write a database of schema 11, and one that applies a dated proposal would drop the date.
- `export` (one file) does not carry dates; `export-set` does.
- The answer to a review is decided in the terminal, not in the form.
- The warning says that a date passed, not whether the note is still true.

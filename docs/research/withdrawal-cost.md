# What SC-014 costs with 10,000 and 100,000 notes

**Status:** one run on 2026-12-24, on synthetic notes of 2 KiB. Not a benchmark: the machine (Intel i7-9750H, 12 threads, 30 GiB, Node 22.23.2) was running other work, with a load average between 30 and 48. Read differences under about 30% as noise.

[`scripts/measure_withdrawal.ts`](../../scripts/measure_withdrawal.ts) runs the same commands with the code from before SC-014 and with the code that has it, first with nothing withdrawn and then with a tenth of the notes withdrawn. To repeat it, extract `src/` of the earlier commit into an empty directory and pass it with `--before`.

## Commands

CPU seconds of the whole process, Node start included. Search, observe and revoke are medians of 5; a batch is one run.

| Command | 10,000 before | 10,000 with SC-014 | 100,000 before | 100,000 with SC-014 |
|---|---|---|---|---|
| **Nothing withdrawn** | | | | |
| search | 0.55 | 0.46 | 0.55 | 0.50 |
| observe | 0.54 | 0.48 | 0.58 | 0.52 |
| revoke | 0.55 | 0.37 | 0.55 | 0.50 |
| batch, 500 new notes | 1.29 | 0.90 | 1.40 | 1.58 |
| batch, 500 retirements | 1.03 | 0.88 | 1.01 | 1.33 |
| **A tenth withdrawn** | | | | |
| search | 0.60 | 0.40 | 0.76 | 0.96 |
| observe | 0.59 | 0.46 | 0.80 | 0.94 |
| revoke | 0.61 | 0.46 | 0.86 | 0.99 |
| batch, 500 new notes | 1.49 | 1.39 | 2.50 | 2.93 |
| batch, 500 retirements | 2.27 | 2.39 | 1.82 | 2.30 |
| observe of a withdrawn text | stored, 0.61 | refused, 0.51 | stored, 0.79 | refused, 0.94 |

- What grows is the number of withdrawals, not of notes: every command reads the whole ledger once. With 10,000 withdrawn records each command spends about 0.15 s of CPU more than before SC-014. The earlier code already paid about 0.25 s to read its ledger of that size.
- The ledger grows 2.3 times in bytes: 1.7 MiB instead of 0.7 MiB for 10,000 withdrawals. The database grows under 1%.
- The first command that writes an older database builds the receipt index: about 0.7 s of extra CPU once with 100,000 notes.
- `restore` of 3,000 notes, comparing each with the marks of 500 withdrawals: 2.6 s of CPU against 2.2 s. An export does not go past 4,096 records, so a restore is never larger than that.

## Load

Loading 100,000 notes in batches of 500, alternating one batch of each code so that both see the same host load: 229 s of CPU before (331 s of wall time) and 222 s with SC-014 (343 s). The last 20 batches cost 1.32 s of CPU each with both. No difference.

The harness loads one code after the other, and there the wall times were 275 s and 501 s for 100,000 notes, and 48 s and 20 s for 10,000, in the opposite order: that is the host, not the code.

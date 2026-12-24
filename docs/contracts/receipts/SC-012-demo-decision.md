# SC-012 — operator decision for a first demo screen

Recorded on 2026-12-24 from an interactive answer of the operator (grant reference: not recorded). The operator:

1. confirms the three scenes of [SC-012](../../specs/SC-012-phone-approval-page.md#scenes) as written;
2. asks for the first screen to be built with invented data, and will see it on their phone before going on.

**What it does not cover:** approval of the rest of SC-012 or of its security text; real data; a listener on the VPN or any address other than loopback; TLS, pairing or later slices; installing anything.

**Open for the operator:** SC-012 says that opening a port, slice S1 included, also needs a [cycle contract](../cycles.md) or a revised EC-04. None was written. The demo listens on 127.0.0.1 only, on an explicit command. Whether the decision above is enough for it is confirmed, or not, when the operator reviews the pull request that would bring it into `main`.

**Built under it:** `cortex phone serve`, its page and its tests; how to see it is in the [guide](../../guides/phone-demo.md). The slice differs from the S1 row of SC-012: it has no TLS and no pairing, and it lets invented proposals be saved or discarded in memory only.

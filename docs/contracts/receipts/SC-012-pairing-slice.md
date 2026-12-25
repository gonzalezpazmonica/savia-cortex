# SC-012 — TLS and pairing slice, with invented data

Recorded on 2026-12-24. Asked for as the next slice after the [first demo screen](SC-012-demo-decision.md), after the operator confirmed the three scenes and the page of its own over their VPN.

**Not covered by that request:** the cycle contract (or revised EC-04) that [SC-012](../../specs/SC-012-phone-approval-page.md#the-rule-about-http) requires before a port is opened has not been written. So nothing was run listening outside loopback; opening the port on a VPN needs the operator's explicit yes. Real data, the memory database and the open decisions of the spec are untouched.

**Built:** `cortex phone serve --dir` with the address, client-range and TLS 1.3 checks; pairing by one-time code, confirmation by fingerprint, revocation and expiry from the command line; signed sessions and decisions; a history of which phone decided, without text; the limits of the spec; a [certificate script](../../../scripts/phone_certificate.sh) and a [guide](../../guides/phone-vpn.md).

**Choices taken as the spec recommends, still the operator's:** D2 (a), own authority with its key destroyed; D3 (a), confirmation on the computer; D4 (a), no check of who holds the phone.

**Differences from the spec:**

- The history lives in the phone's own file, not in a proposal store (there is none here), with channel `phone` only and no principal.
- `cortex phone disable` is not built.
- A pairing that is not confirmed lapses after 10 minutes; the spec is silent.
- Without `origin` in the settings, the origin is the address itself.
- Signed decisions come before slice S3, but apply only to invented proposals held in memory.
- `serve` requires a live code or a phone when it starts; it does not stop if the last phone is revoked while it runs.

**Not verified:** any real phone (the S1 check of [TLS](../../specs/SC-012-phone-approval-page.md#tls)), a real VPN interface, a firewall rule, TalkBack or VoiceOver. Chromium was told to accept the one test certificate by its public key, so it shows nothing about trust on a phone. The command line refuses loopback, so its successful start on a VPN address has been run only through the test hook.

**Not SC-008 decision 2, option B:** a program running as the same user can pair and confirm a key of its own, or change the code. See [what the key proves](../../specs/SC-012-phone-approval-page.md#what-the-key-proves).

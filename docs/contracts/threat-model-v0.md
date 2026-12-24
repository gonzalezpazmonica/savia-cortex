# Threat model v0

**Status:** initial design inventory; no security assessment completed. [Threat tests](../research/threat-results-v0.md) record what each entry does today.

## Assets

Canonical knowledge, provenance and timestamps, namespace boundaries, revocation state, credentials, inference budgets, approval records, backups and evaluation fixtures.

## Threats to test

- Prompt injection or poisoned memory changes a claim, procedure or proposed action.
- Search, reranking, summaries, caches or exports disclose cross-namespace data.
- Revoked content reappears through derived artifacts or stale indexes.
- Model or client forges identity, approval, provenance or expected version.
- Retried requests duplicate a write or spend.
- Provider fallback leaks data or incurs cost without authorization.
- Path traversal, symlinks, SSRF, unsafe deserialization or malicious archive content crosses a boundary.
- Logs or receipts expose credentials or source text.
- Evaluator manipulation promotes an unsafe candidate.
- Resource exhaustion causes unbounded retries, queue growth or storage corruption.

## Baseline controls to specify and verify

Deny by default; ACL before retrieval; untrusted model output; least privilege; bounded inputs, outputs, time and retries; idempotent writes; version checks; local-only default; no implicit egress; secret references; minimized logs; backup integrity and restore; independent evaluation; human authorization bound to an exact candidate hash.

## Phone page (SC-012, proposed)

Added on 2026-12-24 for [SC-012](../specs/SC-012-phone-approval-page.md). The page it describes is not complete: every mitigation below is a requirement, not a guarantee. What exists uses invented data and no memory database: a [plain demo](../guides/phone-demo.md) on 127.0.0.1 only, with `Host` and `Origin` checks and no TLS, pairing or session, where whatever reaches that port (any local program or user, or a phone app when the port is forwarded) can read and decide the invented proposals; and a [version with TLS and pairing](../guides/phone-vpn.md), tested on loopback only, not on a real phone or VPN, and without an independent security review. It extends the assets with device keys and records, pairing codes, sessions, the TLS key and the decision history.

**Trust boundaries:** phone to computer over the person's VPN; the browser page to the server; the server process to the memory files. The VPN is not trusted on its own: other machines on it are treated as hostile.

| Threat | Required mitigation | SC-012 criterion |
|---|---|---|
| The page is reachable from the internet or the home network | One declared address on a named interface, no wildcard or public address, client ranges, firewall rule in the guide, off unless started | 1, 2, 3 |
| Someone on the network reads or alters traffic, or poses as the computer | TLS 1.3 only, one origin the certificate covers and the phone trusts, never tap through a warning | 3, 17 |
| Theft or guessing of a pairing code | One use, 5 minutes, burned after 5 errors, fingerprint confirmed on the computer | 5 |
| An unpaired, revoked or expired device acts or reads | Device key, session and per-decision signature; nothing shown before pairing | 4 |
| Stolen cookie | Short session; a decision also needs the device key. Reading and proposing do not (residual risk) | 4, 6 |
| A foreign page approves on the person's behalf, or frames the page | Signed decision with single-use nonce, `Host` and `Origin` checks, no CORS, `SameSite=Strict`, no framing | 6, 8 |
| Name rebinding to the private address | Exact `Host` check | 3 |
| Proposal text runs script in the page and uses the device key | Text rendered as text, strict content policy, no outside resources | 9 |
| Proposal text persuades or hides content from the reader | Full text, invisible characters marked, claimed provenance labeled as claimed, one decision at a time | 9, 13 |
| What is approved differs from what was shown | With the page as shipped: the screen is drawn from the string that is hashed and signed; the store rechecks the hash. Nothing against a changed page or server (residual risk) | 6, 7, 16 |
| Guessing or flooding | Limits on attempts, requests, connections, sizes and time | 5 |
| Text or secrets in logs, caches or history | Codes and ids only, `no-store`, history without text | 10 |
| Theft of the certificate authority key (if a local authority is used) | Owner-only file, never served; authority limited to the one name and address (a limit on addresses alone leaves domain names open) or its key destroyed after issuing | Guide; not automated |

**Residual risks, not mitigated:**

- An assistant or program running as the same operating-system user can approve, write memory directly, pair a key of its own and alter the served page. A paired phone does not prevent it. See [SC-012](../specs/SC-012-phone-approval-page.md#the-known-gap-an-assistant-with-a-terminal).
- Anyone holding the unlocked phone can approve until the device is revoked. Revoking is done on the computer; a person away from it can only cut that phone off in the VPN, if the VPN allows it.
- Someone watching the screen reads what it shows, and someone coercing the holder gets a valid signature.
- A changed server or a script running in the page's own origin can show one text and sign another; the server cannot detect it, and the browser key gives no protection.
- A false proposal in plain, harmless-looking text can still convince the person who approves it.
- The browser key does not show that the signer is a phone, that the key is in hardware or that a person was verified.
- A copied session cookie, used from an allowed address, lets its holder search and read all visible memory of the namespace and propose, without the device key, for up to 8 hours (use keeps the 15-minute idle limit from ending it). Only decisions are signed. Revoking the device or restarting the page ends the session.
- A compromised phone or browser can sign what the person did not see.
- The program cannot prove that the declared interface is a VPN.
- The decision history can be altered by whoever can write the proposal store; its signatures do not stop rows being removed.
- Denial of service by a machine inside the VPN is bounded, not prevented.

## Open questions

Key management and encryption at rest; OS sandbox guarantees for provider harnesses; deletion propagation through backups; multi-user identity; HTTP transport; privacy/legal review for concrete deployment. Until answered and tested, corresponding guarantees remain unsupported.

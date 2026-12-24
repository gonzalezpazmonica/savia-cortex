# SC-012 — Approve memories from the phone

**Status:** PROPOSED (2026-12-24). Nothing here is implemented, scheduled or claimed. No cycle grant covers it. **Depends on:** [SC-008](SC-008-mcp-proposals.md), its annex A1 and its acceptance command (slices S5b and S7, not yet on the default branch), [SC-006](SC-006-deterministic-first-slice.md) and [SC-007](SC-007-revisable-decisions.md) (hidden and withdrawn records). **Threats:** [threat model, phone page](../contracts/threat-model-v0.md#phone-page-sc-012-proposed).

On 2026-12-24 the operator decided, by interactive question, that they will approve memories from their phone, on a page of its own, reachable only over the person's VPN and only from an authorized device. They also approved the order of the Digital Brain plan (branch `agent/docs-20261224-digital-brain`, file `docs/plans/digital-brain.md`, itself still marked PROPOSED). This is stage 1 of that plan. The decision approves the direction, not this text.

## Scenes

The operator confirms these three before anything is built. They are in Spanish because that is the text to confirm. All data in them is invented. "Someone else" has already set up the computer and paired the phone.

### Escena 1 — Llega una propuesta y la apruebo

Estoy en el autobús. Abro el icono «Memoria» de la pantalla de inicio. Arriba pone «1 por revisar». La toco y leo, entero: «La reunión del huerto pasa a los jueves a las 18:00». Debajo dice quién lo propone (mi asistente), de dónde dice que lo sacó y cuándo. Es correcto. Con el pulgar pulso «Guardar», que está abajo. Me pregunta «¿Guardar esto en tu memoria?» y pulso «Sí, guardar». Sale «Guardado» y «No queda nada por revisar». Guardo el móvil.

### Escena 2 — Veo una equivocada y la rechazo

En la cocina, abro «Memoria». Hay una propuesta: «Ana es alérgica a las nueces». Yo sé que la alérgica es Marta. No hay botón para corregirla. Pulso «Descartar». Me pregunta «¿Descartar? El texto se borra y no se puede recuperar» y pulso «Sí, descartar». Sale «Descartado». Pulso «Anotar algo», escribo «Marta es alérgica a las nueces», veo el texto tal como quedará, pulso «Guardar» y «Sí, guardar».

### Escena 3 — Busco algo de la semana pasada y lo leo

El sábado quiero saber qué apunté del fontanero. Abro «Memoria» y toco «Buscar». Escribo «fontanero caldera», sin fijarme en tildes ni mayúsculas. Sale una línea: «El fontanero revisa la caldera el 3 de enero», con «anotado el martes pasado». La toco y leo la nota entera. Si no hubiera salido, habría visto «No hay ninguna nota con esas palabras» y un botón «Ver lo de la última semana».

**Where the proposal of scene 1 comes from:** letting an assistant propose over MCP (SC-008 slice S6) is not on the default branch, and the plan puts assistants proposing in stage 3. Until then the page is shown with invented proposals and with the person's own.

**What scene 3 does not promise:** search finds notes that contain the words typed, ignoring case and accents. It does not find synonyms: «calentador» does not find «caldera». The list of the last week is the way out. Relevance ranking is stage 2 of the plan.

## What the page does, and what it does not

| Does | Rule |
|---|---|
| List pending observation proposals | Oldest first, with expiry date. Full text, never cut |
| Approve one | One at a time, with a confirmation tap. Bound to the hash of what was shown |
| Reject one | One at a time, with a confirmation tap. The text is erased (SC-008) |
| Propose one of one's own | Creates a `PENDING` proposal through the same store; it is approved like any other. Source is recorded as written on that device |
| Search and read | Current, visible records of one namespace. All typed words, case and accents folded. Also the list of the last 7 days by record date |
| Show recent decisions | What, when, and whether it was from which phone or from the computer |

Not in stage 1: revoking or withdrawing, editing a proposal, approving several at once, any setting, managing devices, export or restore, more than one namespace or person, notifications, offline use. A pending revocation proposal is shown only as a count: «hay cambios que se deciden en el ordenador».

One principal and namespace, taken from the scope file given at launch, as in SC-008. An expired identity refuses every request, with one exception so that SC-008 holds: a signed approval from a session already open (and the nonce it needs) reaches the acceptance function, which ends it as `FAILED` with the identity-expiry code (annex A1, G4), erases the text and changes no record. The phone says it could not be saved. A rejection is refused and the proposal stays `PENDING`, as on the command line. This does not amend SC-008.

## Security

### Off unless started

The page is a separate command (`cortex phone serve`). No other command and not the MCP server opens a socket. `cortex phone disable` leaves a marker that makes `serve` refuse to start, revokes every device and ends every session. Stopping the process closes the port. Stage 1 installs no autostart: whether to add a user service is decision D5.

### The address

The configuration names **one** address and the network interface that holds it, plus the client address ranges allowed (required, never `/0`). `serve` refuses, before opening a socket or writing a file: `0.0.0.0`, `::`, a public, multicast, broadcast or link-local address, more than one address, and an address that the named interface does not have. Loopback is accepted only by the tests. There is no flag to override.

Two limits. A private address range does not prove that an interface is a VPN: the installer chooses it, and `serve` prints interface and address. And Linux may accept a packet for a local address that arrives through another interface, so the client ranges are checked on every connection and the guide asks for a firewall rule as well. Cortex does not configure the firewall.

### TLS

HTTPS only, TLS 1.3, no plain HTTP port and no redirect. The command takes a certificate and key file; it generates none, because Node has no built-in way to do it. The key file must be readable by the owner only. Which certificate to use is decision D2. A certificate the phone does not trust is not supported: the guide must never tell a person to tap through a browser warning.

### Pairing a phone

1. On the computer, `cortex phone pair` prints a code of 8 characters (no 0, 1, I, L, O or U). It works once and lasts 5 minutes. Only its hash is stored.
2. On the phone, the person types it on the pairing screen. The browser creates a signing key (ECDSA P-256, WebCrypto, marked non-extractable) and sends the public part with the code and a signature.
3. The device is `PENDING`. Phone and computer show the same short fingerprint of the key; the person confirms on the computer (decision D3).
4. An active device lasts 90 days. `cortex phone devices` lists, `cortex phone revoke <id>` revokes, both on the computer. A revoked or expired device is refused at its next request.

Device records and pairing codes live in their own owner-only file, never in the main database and never exported.

Before pairing, a phone gets the static pairing screen and nothing else: no count, no names, no text.

### Session and requests

- The phone opens a session by signing a fresh server nonce. Cookie `__Host-`, `Secure`, `HttpOnly`, `SameSite=Strict`. Idle limit 15 minutes, hard limit 8 hours, held in memory: a restart ends all sessions.
- The nonce is requested when the person confirms («Sí, guardar», «Sí, descartar»), not when the text is shown, so reading time never counts against its 5 minutes.
- If the session has ended by then, the phone opens a new one with the device key and then asks for the nonce; the person does nothing more, and the signature still covers the hash of the text on screen. If the proposal is no longer pending, or the device is no longer active, the screen says so in plain words and nothing changes.
- Every request must carry the exact configured `Host`. Every write must carry the exact configured `Origin` and a JSON content type. No CORS headers.
- **Every decision is signed by the device key** over: a version tag, the action, the proposal id, the payload hash, the device id and a single-use nonce that expires in 5 minutes. A page on another site can neither sign nor read the nonce, and a stolen cookie alone decides nothing.
- Pages send `Content-Security-Policy: default-src 'self'; frame-ancestors 'none'` with no inline script, `Cache-Control: no-store` and `Referrer-Policy: no-referrer`. Nothing is loaded from outside.
- Proposal text, provenance and record text are written as text, never as markup or links. Invisible and direction-changing characters are shown as visible marks, so the person sees that they are there.

### Bound to what was shown

The server sends the canonical payload string that SC-008 hashes. The phone renders the screen from that string, computes its SHA-256 itself and signs that value. The server compares it with the stored `payload_hash` and applies the change through the SC-008 acceptance function, which rechecks state, expiry, identity and version inside its transaction. A different hash changes nothing and the proposal stays `PENDING`.

### Attempts and resources

| Limit | Value |
|---|---|
| Wrong pairing codes | 5 in 5 minutes burns every live code and blocks pairing for 60 s |
| Failed authentications | 10 per 5 minutes per source address, then `429` |
| Requests | 120 per minute per source address |
| Open connections | 8 per source address, 32 in all |
| Live codes, active devices | 1 and 5 |
| Text of «Anotar algo» | 8 KiB of UTF-8 |
| Request body and headers | 80 KiB and 16 KiB |
| Time per request | 10 s |

The values are ceilings for the implementation to fix and test. The text limit is lower than the 64 KiB of SC-008 because JSON can write one byte of text as six: 8 KiB becomes at most 48 KiB in a request. A longer note is refused on screen before it is sent.

### Who decided, and from where

A table in the proposal store, never in the main database and never exported, holds one row per decision attempt: proposal id, payload hash, action, channel (`phone` or `terminal`), principal, device id and name, time, the device signature and the outcome. It holds no text. The `terminal` rows need a small addition to the acceptance command. Logs carry codes and device ids only: no text, code, cookie or key.

An approval can be interrupted after the record is written and before the proposal state says so; a later operation then marks it `ACCEPTED` ([SC-008](SC-008-mcp-proposals.md) annex A1, G15). So the row of an approval is committed, without outcome, before the main database is written, and its outcome is written in the same transaction that sets the end state, whichever operation runs it. A rejection writes its row in the transaction that rejects. If that later operation finds more than one row of the proposal without outcome, it cannot know which attempt applied and marks each `uncertain`. A row without outcome on a proposal still `PENDING` is shown as not finished, never as a decision. This changes the S7 acceptance function, which today opens one transaction.

The table counts against the 64 MiB ceiling of the whole proposal store (SC-008). It keeps the last 1,000 decisions, removing older rows when it adds one, and never a row without outcome whose proposal is still pending. Lack of room never refuses a decision row or its outcome.

### The rule about HTTP

Today [ROADMAP](../../ROADMAP.md) says HTTP exposure requires a separate contract and approval, the [MCP contract](../contracts/mcp-v0.md#transport-and-boundary) keeps remote HTTP out of scope until an authentication, TLS, authorization and threat contract is approved, and the [threat model](../contracts/threat-model-v0.md#open-questions) lists HTTP transport as unsupported. This spec, with its threat section, is that contract **for this page only**: one HTTPS listener, on one VPN address, for one person, off unless started. Approving it grants no execution. It fixes the design contract; opening the port, S1 included, also needs a new [cycle contract](../contracts/cycles.md) or a revised EC-04 (which today excludes HTTP), granted and recorded. MCP stays on stdio. Public exposure and multi-user service stay out. The three documents are changed by the implementation that first listens, not by this proposal.

## The known gap: an assistant with a terminal

**A paired phone does not close it.** An assistant that runs commands as the same user as Cortex can, today and with this spec:

- run `cortex proposals accept`, or `cortex observe`, which writes memory with no proposal at all;
- write the database files, or change Cortex's code, including the page it serves;
- run `cortex phone pair`, type the code into a key it created itself and confirm it. The server cannot tell a key held by a script from one held by a phone.

The phone key does protect against someone else on the VPN, a foreign web page, and approving something other than what was shown. Against a copied cookie it protects decisions only: whoever holds one can search, read and propose until the session ends.

| Option | Closes the gap? | Cost |
|---|---|---|
| G-A. Phone key as above; the history marks each decision as phone or computer | No. Shows honest mistakes, not an assistant that wants to hide them | None beyond this spec |
| G-B. G-A plus a "phone only" mode: the terminal accept command refuses | No. One more obstacle; `observe` and direct file writes remain | Small, plus a recovery path for a lost phone |
| G-C. Cortex runs as **another operating-system user** that owns database, keys and code; the assistant reaches it only through a narrow channel; `pair` and `revoke` need that user's password | **Yes**, if the assistant has no administrator rights (not with password-free `sudo`) | A new spec: how MCP reaches a service it can no longer open. Installation needs administrator rights and gets harder. Several days, not estimated |
| G-D. Cortex on another computer or virtual machine | Yes, if the assistant has no access to it | A second machine to keep, plus most of the work of G-C |

**Recommendation:** G-A in stage 1, described to the person as what it is, and G-C as its own spec before stage 3, when an assistant starts proposing. Until then nothing in Cortex or its documentation may say that only the phone can approve. SC-008 decision 2 already records this limit; this spec does not change it.

## Reuse

| Source | What is there | Use |
|---|---|---|
| `scripts/savia-bridge.py` in the public Savia repository (read 2026-12-24) | Python HTTP server with self-signed TLS from the `openssl` program, long-lived bearer tokens, cookie sessions, `Origin` and `Host` checks, a failed-attempt limit. Listens on all interfaces by default; no device pairing | No code. Ideas: `Host` and `Origin` checks, no credential in a URL, refuse to start without TLS |
| Cortex `ProposalStore` and the SC-008 acceptance function | Immutable proposals, payload hash, expiry, erasure | Reused as is. No second way to write memory |

## Dependencies

No new package. The server uses `node:https` and `node:crypto`; the page is plain HTML, CSS and JavaScript using the browser's own WebCrypto. Making a certificate is the installer's job, with a tool of their choice (D2). A QR code would need a library or own code and is left out; if typing the code proves hard in the observed session, it becomes a separate decision.

## Accessible and one-handed

- Actions at the bottom of the screen, reachable with a thumb; targets of at least 48 px; «Descartar» and «Guardar» apart. The approve button sits after the end of the text, so a long text must be scrolled through.
- No action depends on a swipe, a long press, hover, colour alone or a time limit. Contrast of at least 4.5:1.
- Works at 200 % text size without sideways scrolling; labelled controls, readable by TalkBack and VoiceOver; status messages are announced.
- Spanish, plain words: no «hash», «token», «namespace» or error codes on screen.

## Acceptance criteria

Automated criteria run offline, on synthetic data, with no model, on loopback with a test certificate.

1. `serve` refuses every address listed in [The address](#the-address), a missing client range, a missing or widely readable key, and a disabled state; after each refusal no port is open and no file was created.
2. Without `serve`, no Cortex command or MCP session listens on any port. After `disable`, `serve` refuses and no previous device or session works.
3. A connection from outside the client ranges, a wrong `Host`, a wrong `Origin` or plain HTTP gets nothing.
4. **An unpaired device cannot approve**, reject, propose, search or read. Each route is tried with no session, a forged cookie, an unconfirmed device, a revoked one, an expired one and a signature from another key; records and proposals are unchanged.
5. A code works once and not after 5 minutes. Five wrong codes burn the live code. Two phones racing one code enrol at most one.
6. A decision with a wrong hash, a reused or expired nonce, or a signature for another action or proposal changes nothing.
7. Approving creates exactly one record, also when tapped twice or retried after a lost answer. Rejecting erases the text.
8. A request made by a page on another origin, with the victim's cookie, changes nothing.
9. Markup, links and control characters in a proposal or record appear as inert text.
10. Every decision leaves one row with channel, device, time and outcome, and no text; logs hold no text, code, cookie or key. An approval interrupted between the record and the state update still ends with its row, filled when the next operation settles the proposal.
11. Search returns a note for its words in another order, without accents and in another case, and never returns a revoked, withdrawn or other-namespace record.
12. An automated check of the pages finds no unlabeled control and no target under 48 px; a manual pass at 200 % text size and with a screen reader is recorded.
13. **Roadmap, observed session:** a non-technical person proposes, approves on the phone and finds it again, unaided: **at least 4 of 5 attempts succeed and the median time is at most 3 minutes**. Invented data only, no data about the person recorded; installation is done by someone else and timed apart. Approving a proposal that was planted as wrong makes the attempt fail. Five attempts by one person find gross faults only.
14. Stage 1 does not pass if fewer than 4 of 5 succeed, if an unpaired device approves, or if something enters memory through the page without an approval.
15. A text left on screen for longer than 5 minutes, and for longer than 15 minutes, is still approved with the two taps, with nothing else asked of the person.

## Slices

One working day each, with its tests. That is a target, not a measurement: a slice that does not fit is split, and authority checks are never what gets cut. No real data before S2 is done.

| Slice | Result you can see |
|---|---|
| S1 | Entry: a new cycle contract, or a revised EC-04, that covers this listener, granted and recorded. **A proposal on the phone.** `serve` with the address and TLS rules, pairing by code into a session, read-only list of seeded invented proposals. First check on a real phone that the chosen certificate and the key in the browser work |
| S2 | Device key, confirmation on the computer, revocation, expiry, limits |
| S3 | Approve and reject, signed and bound to the hash; decision history. Needs SC-008 S7 merged |
| S4 | «Anotar algo» |
| S5 | Search, last week, read |
| S6 | `disable`, accessibility pass, installation guide, changes to the three documents about HTTP. Then the observed session |

Not yet verified, all to be checked in S1: that the target phone browsers trust a locally issued certificate once installed, honour its name limits, keep the key across weeks (some delete site data after days without a visit) and offer what the page needs.

## Decisions for the operator

| # | Question | Options and cost | Recommendation |
|---|---|---|---|
| D1 | The assistant-with-terminal gap | G-A to G-D [above](#the-known-gap-an-assistant-with-a-terminal) | G-A now, G-C before stage 3 |
| D2 | Which certificate | (a) Own local authority, limited to private addresses, installed once on the phone: no third party; a manual step by the installer, and whoever holds its key can impersonate private addresses to that phone. (b) Certificate the VPN provider issues for a machine name: nothing to install on the phone; depends on that provider and the machine name becomes public in certificate logs | (a); (b) accepted, since `serve` only takes files. Only (b) would later allow asking for the phone's fingerprint sensor |
| D3 | Confirm the new phone on the computer | (a) Yes: one more step at installation. (b) No: whoever sees the code in time enrols | (a) |
| D4 | Ask who is holding the phone | (a) No: an unlocked phone in another hand can approve. (b) A PIN on the page: more to remember, slower, weak. (c) Fingerprint sensor: needs D2 (b) and more work | (a) in stage 1, stated in the guide |
| D5 | Keep the page running | (a) Started by hand: the phone fails after a computer restart. (b) A user service set up by the installer: a port open whenever the computer is on | (b), as an explicit installer step that `disable` also removes |

## Rollback

Stop the process or run `disable`: no port is left open. Memory and proposals stay as they are; approved notes are ordinary records. Removing the feature removes the command, the page, the device file and the history table, which nothing else reads.

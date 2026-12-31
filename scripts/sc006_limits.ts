// Bound of each CLI command the SC-006 scenario runs. The scenario applies it and
// tests/sc006_acceptance.test.ts sizes its outer guard from it, so there is one figure.
import { HANG_MS } from '../tests/support/hang.ts';
export const CLI_TIMEOUT_MS = HANG_MS;

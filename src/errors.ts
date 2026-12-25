export class CortexError extends Error {
  readonly code: string;
  // Optional human-readable explanation. Only startup failures that the operator can fix
  // carry one; it never contains caller data.
  readonly detail?: string;
  // The raw error this one stands in for. Never printed unless the operator opts in
  // with CORTEX_DIAGNOSE=1 (see src/cli.ts).
  constructor(code: string, detail?: string, cause?: unknown) {
    super(code, cause === undefined ? undefined : {cause});
    this.code = code;
    this.detail = detail;
  }
}

// SC-014: a text that was withdrawn is about to be stored again. It names record identifiers, never text.
export class WithdrawnBefore extends CortexError {
  readonly recordIds: string[];
  constructor(recordIds: string[], detail: string) {
    super('WITHDRAWN_BEFORE', detail);
    this.recordIds = recordIds;
  }
}

// SC-008 annex A2: a note differs from the text only in spaces, capitals or accents, and the person decides.
export class SimilarExists extends CortexError {
  readonly recordIds: string[];
  constructor(recordIds: string[], detail: string) {
    super('SIMILAR_EXISTS', detail);
    this.recordIds = recordIds;
  }
}

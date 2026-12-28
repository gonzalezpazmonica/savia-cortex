// The yes given in the form (SC-008 annex A2), applied by the very command of the terminal. It adds one thing: the note
// says that it came in by the form (SC-006 annex A4). src/mcp_form.ts runs it as a process of its own, so the server
// never writes to the main database. It proves no more than the form does: whoever can run commands can run this one.
import { ProposalStore } from './proposal_store.ts';
import { runProposals } from './proposals_cli.ts';

const accept = ProposalStore.prototype.accept;
ProposalStore.prototype.accept = function (id, hash, owner, options) {
  return accept.call(this, id, hash, owner, {...options, door: 'form'});
};

process.umask(0o077);
runProposals(process.argv.slice(2));

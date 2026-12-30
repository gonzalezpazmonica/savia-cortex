// SC-032: how a proposal about a thing with a name is shown to the person, in the terminal. Apart from src/names.ts,
// which the store loads.
import type { Thing } from './names.ts';
import type { ProposalView } from './proposal_store.ts';
import { type Commands, visible } from './proposal_view.ts';

const STATES = {PENDING: 'pendiente', ACCEPTED: 'aceptada', REJECTED: 'rechazada', EXPIRED: 'caducada', FAILED: 'no aplicada'};

export function describeName(view: ProposalView, all: Thing[]) {
  const payload = view.payload;
  const safe = (value: unknown) => visible(String(value ?? ''), true).shown;
  // A thing named by its identifier is shown with its names, which is what the person can judge.
  const thing = (id: unknown) => {
    const found = all.find(one => one.id === id);
    return found ? `${found.names.map(name => `«${safe(name)}»`).join(', ')} (${safe(found.id)})` : `${safe(id)}, que ya no está`;
  };
  const asks = payload === null ? [] :
    payload.action === 'create' ? [`Dar de alta una cosa: «${safe(payload.name)}», clase «${safe(payload.class)}».`,
      ...(payload.suggested_from === undefined ? [] : [`La propone Cortex porque sale en ${safe(payload.suggested_from)} recuerdos en uso.`])] :
    payload.action === 'alias' ? [`Otro nombre, «${safe(payload.name)}», para ${thing(payload.entity_id)}.`] :
    [`Son la misma cosa: ${thing(payload.retired_id)} pasa a ser ${thing(payload.entity_id)}.`];
  const data = {proposal_id: view.proposal_id, operation: view.operation, state: view.state, state_text: STATES[view.state],
    failure_code: view.failure_code, payload_hash: view.payload_hash, proposed_at: view.proposed_at, expires_at: view.expires_at,
    proposer: {principal: safe(view.principal), namespace: safe(view.namespace)},
    name_change: payload, effect: view.state === 'PENDING' ? {code: 'names'} : null};
  const text = (commands: Commands) => [
    `Propuesta ${view.proposal_id}`, `Estado: ${STATES[view.state]}`, ...asks,
    ...(view.state !== 'PENDING' ? [] : ['', 'Con un sí cambia lo que responde «qué sé de». No cambia ningún recuerdo.', '',
      'Huella de lo que estás viendo:', `  ${view.payload_hash}`, '', 'Para decir que sí:', `  ${commands.accept}`, '',
      'Para decir que no:', `  ${commands.reject}`]),
  ].join('\n') + '\n';
  return {data, text};
}

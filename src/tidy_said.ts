// What is said of a search with the model that sends nothing or that stops, in the terminal and in the conversation alike.
// src/tidy_cli.ts says that no reason is missing here: this module does not name the one that asks the model.
import { MAX_WAITING } from './tidy_store.ts';

export const NOTHING = {
  NOT_CONFIGURED: 'No hay ningún modelo configurado',
  NOT_EXAMINED: 'El modelo no ha hecho el examen (cortex modelo examinar)',
  OUTDATED: 'El examen del modelo ya no vale: ha cambiado el modelo, el destino o el examen (cortex modelo examinar)',
  NO_KIND: 'El modelo no puede proponer nada ahora',
  NO_PROJECT: 'No hay ningún proyecto permitido',
  TRAY_FULL: `La bandeja está llena (caben ${MAX_WAITING}). Responde a alguna propuesta y vuelve a buscar`,
  CAP: 'No queda sitio bajo los topes de la configuración para preguntar por una pareja',
  ALL_COMPARED: 'No queda ninguna pareja por preguntar'};
export const STOPPED = {
  AUTH_REQUIRED: 'el modelo pide iniciar sesión', ENTITLEMENT_DENIED: 'el modelo no lo permite o pide un pago', QUOTA_EXHAUSTED: 'se ha agotado la cuota',
  BUDGET_EXCEEDED: 'el texto no cabe en context_tokens', PROVIDER_UNAVAILABLE: 'el modelo no responde', POLICY_DENIED: 'el modelo se niega',
  INVALID_OUTPUT: 'la respuesta no sirve', CANCELLED: 'se ha cancelado o ha pasado el plazo', CAP: 'se ha llegado al tope de llamadas o de tokens',
  TRAY_FULL: `la bandeja está llena (caben ${MAX_WAITING})`, NOTICE_CHANGED: 'ha cambiado la configuración a la que dijiste que sí',
  OUTCOME_UNKNOWN: 'el envío se ha cortado y no se sabe si salió'};

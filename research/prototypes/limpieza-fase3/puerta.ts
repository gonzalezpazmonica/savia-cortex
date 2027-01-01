// What the gate (puerta.mjs) keeps, and what of it the harness uses. Not product code.
import type { Consumption } from '../comun/permiso.ts';

/** `left` and `used`: of this go of the product. `over`: a call spent more than the margin of the permit. */
export type Gate = {model: string; margin_tokens: number; usd_per_million_tokens: number; expires: number;
  left: Consumption; used: Consumption; blocked?: 'cap' | 'model'; over?: boolean; others?: string[]};

export { declared, gatePath, otherModels, readGate, writeGate } from './puerta.mjs';

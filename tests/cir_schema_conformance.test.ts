import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

// Structural conformance between the merged inference request schema and its
// published contract (docs/contracts/cir-v0.md, section "Contract") and
// SC-002. No JSON Schema validator: both files are read and compared as data.

const root = new URL('../', import.meta.url);
const schema = JSON.parse(readFileSync(new URL('schemas/inference-request.schema.json', root), 'utf8'));
const contract = readFileSync(new URL('docs/contracts/cir-v0.md', root), 'utf8');
const sc002 = readFileSync(new URL('docs/specs/SC-002-cir-entitlements-and-budgets.md', root), 'utf8');

function section(markdown: string, heading: string): string {
  const start = markdown.indexOf(`\n## ${heading}\n`);
  assert.notEqual(start, -1, `missing section ## ${heading}`);
  const rest = markdown.slice(start + heading.length + 5);
  const end = rest.indexOf('\n## ');
  return end === -1 ? rest : rest.slice(0, end);
}

const contractSection = section(contract, 'Contract');

// Every element the contract enumerates for an inference request, in the
// order of the sentence "An inference request includes ...", mapped to the
// schema property (or properties) that carries it.
const CONTRACT_TO_SCHEMA: ReadonlyArray<readonly [string, readonly string[]]> = [
  ['`request_id`', ['request_id']],
  ['`purpose`', ['purpose']],
  ['`namespace`', ['namespace']],
  ['data classification', ['data_classification']],
  ['capability', ['capability']],
  ['deadline', ['deadline_seconds']],
  ['maximum retries', ['max_retries']],
  ['maximum cost/tokens when measurable', ['max_cost_minor', 'max_input_tokens']],
  ['permitted providers', ['allowed_providers']],
  ['output schema', ['output_schema']],
];

// Contract elements with no schema property on main. Not asserted: changing
// the schema or the contract is an operator decision (SC-002 is PROPOSED).
// See HALLAZGO in runs/quema/cortex-cir-schema-conformance.done.
const NOT_IN_SCHEMA: readonly string[] = [
  'cancellation policy',
];

function enumeratedElements(text: string): string[] {
  const match = /An inference request includes (.+?)\. /s.exec(text);
  assert.ok(match, 'contract sentence "An inference request includes ..." not found');
  return match[1].replace(/\s+/g, ' ').split(/, | and (?=[^,]*$)/).map(item => item.trim());
}

test('schema declares draft 2020-12, a closed object and only known required fields', () => {
  assert.equal(schema.$schema, 'https://json-schema.org/draft/2020-12/schema');
  assert.equal(schema.type, 'object');
  assert.equal(schema.additionalProperties, false);
  assert.equal(schema.patternProperties, undefined, 'patternProperties would reopen the object');
  assert.ok(Array.isArray(schema.required) && schema.required.length > 0);
  assert.equal(new Set(schema.required).size, schema.required.length, 'duplicate required entries');
  for (const field of schema.required) {
    assert.ok(Object.hasOwn(schema.properties, field), `required field ${field} has no property`);
  }
});

test('the mapping table covers exactly what the contract enumerates', () => {
  const mapped = CONTRACT_TO_SCHEMA.map(([element]) => element);
  assert.deepEqual(enumeratedElements(contractSection), [...mapped, ...NOT_IN_SCHEMA]);
});

test('every contract element maps to a schema property', () => {
  for (const [element, properties] of CONTRACT_TO_SCHEMA) {
    for (const property of properties) {
      assert.ok(Object.hasOwn(schema.properties, property), `${element} -> ${property} missing from schema`);
    }
  }
});

test('field names the contract writes literally are the schema property names', () => {
  const literal = [...enumeratedElements(contractSection).join(' ').matchAll(/`([a-z_]+)`/g)].map(m => m[1]);
  assert.deepEqual(literal, ['request_id', 'purpose', 'namespace']);
  for (const name of literal) {
    assert.ok(Object.hasOwn(schema.properties, name), `${name} missing from schema`);
  }
});

test('cost and token limits stay optional because the contract bounds them only "when measurable"', () => {
  // cir-v0: "maximum cost/tokens when measurable"; SC-002: "unavailable usage remains unknown".
  assert.match(contractSection, /maximum cost\/tokens when measurable/);
  assert.match(sc002, /unavailable usage remains unknown/);
  for (const property of ['max_cost_minor', 'max_input_tokens']) {
    assert.ok(!schema.required.includes(property), `${property} must not be required`);
  }
});

// Enumerations and limits: neither cir-v0 "Contract" nor SC-002 fixes a
// literal enum or numeric bound for a request field (data_classification and
// capability values, deadline/retry bounds and schema_version are fixed only
// by the schema), so none is asserted here.

const SECRET_SEGMENTS = new Set([
  'secret', 'secrets', 'credential', 'credentials', 'token', 'password', 'passwd',
  'passphrase', 'apikey', 'bearer', 'authorization', 'cookie', 'privatekey',
]);
const SECRET_PAIRS = /(^|_)(api_key|private_key|access_tokens?|refresh_tokens?|auth_tokens?|session_tokens?|client_secret)(_|$)/;

function propertyNames(node: unknown, path: string, out: string[]): string[] {
  if (Array.isArray(node)) {
    node.forEach((item, index) => propertyNames(item, `${path}[${index}]`, out));
  } else if (node && typeof node === 'object') {
    for (const [key, value] of Object.entries(node)) {
      if (key === 'properties' && value && typeof value === 'object') {
        for (const name of Object.keys(value)) out.push(`${path}.properties.${name}`);
      }
      propertyNames(value, `${path}.${key}`, out);
    }
  }
  return out;
}

function looksLikeSecret(name: string): boolean {
  const normalized = name.replace(/([a-z])([A-Z])/g, '$1_$2').replace(/-/g, '_').toLowerCase();
  return SECRET_PAIRS.test(normalized) || normalized.split('_').some(segment => SECRET_SEGMENTS.has(segment));
}

test('no schema property carries a plaintext secret', () => {
  // cir-v0: "Secrets are references to an OS-backed secret store and never appear in requests".
  assert.match(contractSection, /Secrets are references to an OS-backed secret store and never appear in requests/);
  for (const bad of ['api_key', 'apiKey', 'password', 'provider_token', 'client_secret', 'access_tokens', 'credentials']) {
    assert.ok(looksLikeSecret(bad), `detector misses ${bad}`);
  }
  assert.ok(!looksLikeSecret('max_input_tokens'), 'a token count is not a credential');
  const names = propertyNames(schema, '$', []);
  assert.ok(names.includes('$.properties.request_id'));
  const offending = names.filter(path => looksLikeSecret(path.slice(path.lastIndexOf('.') + 1)));
  assert.deepEqual(offending, []);
});

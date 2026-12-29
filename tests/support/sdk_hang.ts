// What the MCP SDK client does of its own, in the tests. It gives up on a request after 60 s: here
// that is the cap against hangs, and a request that names its own timeout keeps it. And it starts a
// server with little more than HOME: here the server gets the state, the deadline and the options of Node of the test too.
import { DEFAULT_INHERITED_ENV_VARS } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Protocol } from '@modelcontextprotocol/sdk/shared/protocol.js';
import { HANG_MS } from './hang.ts';

DEFAULT_INHERITED_ENV_VARS.push('CORTEX_STATE_DIR', 'XDG_STATE_HOME', 'CORTEX_MCP_DEADLINE_MS', 'NODE_OPTIONS');

const request = Protocol.prototype.request;
Protocol.prototype.request = function (this: Protocol<any, any, any>, message, schema, options) {
  return request.call(this, message, schema, {timeout: HANG_MS, ...options});
} as typeof request;

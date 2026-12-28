// The MCP SDK client gives up on a request after 60 s of its own. In the tests that deadline is the
// cap against hangs too; a request that names its own timeout keeps it.
import { Protocol } from '@modelcontextprotocol/sdk/shared/protocol.js';
import { HANG_MS } from './hang.ts';

const request = Protocol.prototype.request;
Protocol.prototype.request = function (this: Protocol<any, any, any>, message, schema, options) {
  return request.call(this, message, schema, {timeout: HANG_MS, ...options});
} as typeof request;

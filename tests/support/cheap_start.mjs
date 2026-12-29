// Loaded first by every process the suite starts (NODE_OPTIONS, set in state_dir.ts). Node takes the types out of
// the sources with a WebAssembly module that V8 then optimizes, which costs a short process more than it saves. This
// changes how that module is compiled and nothing of what it answers. NODE_OPTIONS does not take the flag itself.
import { setFlagsFromString } from 'node:v8';

setFlagsFromString('--liftoff-only');

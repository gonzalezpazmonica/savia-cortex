// Loaded with --import by a test that runs a command: the clocks of the process jump at every look, so that a copy of
// any size takes too long. Only a test can load it: the product reads nothing that says so.
let looks = 0;
performance.now = () => ++looks * 10_000_000;
process.hrtime.bigint = () => BigInt(++looks) * 10_000_000_000_000n;

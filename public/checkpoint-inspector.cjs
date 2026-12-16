// Node 22+ can synchronously import this portable script as a side effect.
require('./checkpoint-inspector.js');
module.exports = globalThis.CheckpointInspector;

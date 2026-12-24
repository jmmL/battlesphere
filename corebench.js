// One core's share of the speed test: the network's own matrix product (kern.wasm), over and over for a fixed time.
'use strict';
onmessage = async (e) => {
  try {
    const mem = new WebAssembly.Memory({ initial: 512 });
    const env = { memory: mem, expf: (x) => Math.fround(Math.exp(x)), tanh: Math.tanh };
    const kern = (await WebAssembly.instantiate(await (await fetch('kern.wasm')).arrayBuffer(), { env })).instance.exports;
    const m = 64, n = 256, k = 256, a = 16 << 20, b = a + 4 * m * k, c = b + 4 * n * k;
    new Float32Array(mem.buffer, a, m * k + n * k).fill(0.001);
    let calls = 0;
    const began = performance.now();
    while (performance.now() - began < e.data.ms) {
      kern.gemmNT(m, n, k, a, k, b, k, 0, c, n);
      calls++;
    }
    postMessage({ rate: (2 * m * n * k * calls) / ((performance.now() - began) * 1e6) });
  } catch (x) {
    postMessage({ fail: String((x && x.message) || x) });
  }
};

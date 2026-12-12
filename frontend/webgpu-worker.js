// All weights, tokenizer files and ONNX runtime assets are read from this origin.
import { env, pipeline } from './vendor/transformers.min.js';
env.allowRemoteModels = false;
env.allowLocalModels = true;
env.localModelPath = '/models/';
env.backends.onnx.wasm.wasmPaths = new URL('/vendor/', self.location.origin).href;
env.backends.onnx.wasm.numThreads = 1;
let extractor;
let device = navigator.gpu ? 'webgpu' : 'wasm';
async function extract(text) {
  extractor ||= pipeline('feature-extraction', 'mixedbread-ai/mxbai-embed-xsmall-v1', { device, dtype: 'q8' });
  return (await extractor)(text, { pooling: 'mean', normalize: true });
}
self.onmessage = async ({ data: { id, type, text } }) => {
  if (type !== 'EMBED') return;
  try {
    let output;
    try { output = await extract(text); }
    catch (error) {
      if (device !== 'webgpu') throw error;
      extractor = null;
      device = 'wasm';
      output = await extract(text);
    }
    self.postMessage({ id, ok: true, device, embedding: Array.from(output.data) });
  } catch (error) { self.postMessage({ id, ok: false, error: error.message }); }
};

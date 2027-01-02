import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { buildResource } from '../../scripts/build-resource.mjs';

/*
 * Besides the usual server, client and page, this resource ships its own speech recogniser:
 *  - the engine: sherpa-onnx's WebAssembly build, straight from the npm package (Apache-2.0)
 *  - the model: a small English speech model (Apache-2.0), downloaded once into vendor/ and checked
 * Both end up in dist/ui/speech/. Nothing of either is kept in git.
 */

const MODEL = {
  name: 'sherpa-onnx-zipformer-small-en-2023-06-26',
  url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-zipformer-small-en-2023-06-26.tar.bz2',
  files: {
    'encoder.onnx': ['encoder-epoch-99-avg-1.int8.onnx', '3a6ac78a31cc2c60ca8c1e2e2f43c878fbbcaf051ada4900e0a42ef8ba53d375'],
    'decoder.onnx': ['decoder-epoch-99-avg-1.int8.onnx', 'f462ab9189ba6f9b2658774e6bf3d651913de54a3833655dc5e093e2f5e4c2b6'],
    'joiner.onnx': ['joiner-epoch-99-avg-1.int8.onnx', '6b183b6ec656e4d3ca6b86d0aeca992dac14df80aae6b416d7c068d0ff2bd4d7'],
    'tokens.txt': ['tokens.txt', '49e3c2646595fd907228b3c6787069658f67b17377c60aeb8619c4551b2316fb'],
  },
};

const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const vendor = path.resolve('vendor', 'model');
const good = () => Object.entries(MODEL.files).every(([as, [, sum]]) => fs.existsSync(path.join(vendor, as)) && sha256(path.join(vendor, as)) === sum);

async function fetchModel() {
  if (good()) return;
  console.log(`sb-voicecast: downloading the speech model (about 110 MB, once) from ${MODEL.url}`);
  const tmp = path.resolve('vendor', 'tmp');
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });
  fs.mkdirSync(vendor, { recursive: true });
  const archive = path.join(tmp, 'model.tar.bz2');
  try {
    // curl follows the proxy settings of whatever machine this runs on; Node's fetch is the fallback.
    try { execFileSync('curl', ['-fsSL', '--retry', '3', '-o', archive, MODEL.url], { stdio: ['ignore', 'ignore', 'inherit'] }); }
    catch {
      const res = await fetch(MODEL.url);
      if (!res.ok) throw new Error(`download failed (${res.status})`);
      fs.writeFileSync(archive, Buffer.from(await res.arrayBuffer()));
    }
    execFileSync('tar', ['-xjf', archive, '-C', tmp]);
    for (const [as, [from, sum]] of Object.entries(MODEL.files)) {
      const src = path.join(tmp, MODEL.name, from);
      if (sha256(src) !== sum) throw new Error(`${from} is not the file this build expects`);
      fs.copyFileSync(src, path.join(vendor, as));
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** The engine's loader is written for Node. Two small edits let it keep its files in memory in a page. */
function engineForPages(glue) {
  const raw = 'if(!ENVIRONMENT_IS_NODE){throw new Error("NODERAWFS is currently only supported on Node.js environment.")}';
  const loop = 'for(var _key in NODERAWFS){';
  if (!glue.includes(raw) || !glue.includes(loop)) throw new Error('the sherpa-onnx loader changed; build.mjs needs a look before this version can be used');
  return glue.replace(raw, '').replace(loop, 'for(var _key in (ENVIRONMENT_IS_NODE?NODERAWFS:{})){');
}

await buildResource({ server: 'server/main.ts', client: 'client/main.ts', ui: 'ui' });

const out = path.resolve('dist', 'ui', 'speech');
fs.mkdirSync(out, { recursive: true });
const sherpa = path.dirname(createRequire(import.meta.url).resolve('sherpa-onnx/package.json'));
const read = (file) => fs.readFileSync(file, 'utf8');
fs.writeFileSync(path.join(out, 'worker.js'), [
  read('speech/shim.js'),
  engineForPages(read(path.join(sherpa, 'sherpa-onnx-wasm-nodejs.js'))),
  'var SherpaFactory = module.exports;',
  read(path.join(sherpa, 'sherpa-onnx-asr.js')),
  read('speech/engine.js'),
].join('\n'));
fs.copyFileSync(path.join(sherpa, 'sherpa-onnx-wasm-nodejs.wasm'), path.join(out, 'sherpa.wasm'));
fs.copyFileSync('speech/NOTICE.txt', path.join(out, 'NOTICE.txt'));

if (process.env.SB_VOICECAST_SKIP_MODEL === '1') {
  console.warn('sb-voicecast: built WITHOUT the speech model (SB_VOICECAST_SKIP_MODEL=1). Voice casting will not hear anything from this build.');
} else {
  await fetchModel();
  for (const as of Object.keys(MODEL.files)) fs.copyFileSync(path.join(vendor, as), path.join(out, as));
}

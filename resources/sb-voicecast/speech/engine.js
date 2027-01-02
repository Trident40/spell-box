/*
 * The listening half of sb-voicecast's own recogniser. The build puts this file after the speech
 * engine (sherpa-onnx, WebAssembly) in dist/ui/speech/worker.js. It loads the engine and the small
 * English model once, then turns short clips of sound into the words it heard. Everything stays
 * on the player's PC.
 *
 * It normally runs as a worker, off the page's own thread. Where workers aren't allowed it runs in
 * the page: same code, same messages.
 */
(function () {
  var recogniser = null;

  function get(url) {
    return new Promise(function (resolve, reject) {
      var x = new XMLHttpRequest();
      x.open('GET', url, true);
      x.responseType = 'arraybuffer';
      x.onload = function () {
        // A file served by the game has status 0 or 200.
        if ((x.status === 200 || x.status === 0) && x.response && x.response.byteLength) resolve(new Uint8Array(x.response));
        else reject(new Error('could not read ' + url + ' (' + x.status + ')'));
      };
      x.onerror = function () { reject(new Error('could not read ' + url)); };
      x.send();
    });
  }

  function load(base) {
    var files = ['sherpa.wasm', 'encoder.onnx', 'decoder.onnx', 'joiner.onnx', 'tokens.txt'];
    return Promise.all(files.map(function (f) { return get(base + f); })).then(function (parts) {
      var M = { wasmBinary: parts[0], print: function () {}, printErr: function () {} };
      var made = SherpaFactory(M);
      return Promise.resolve(made).then(function () {
        for (var i = 1; i < files.length; i++) M.FS.writeFile('/' + files[i], parts[i]);
        recogniser = new OfflineRecognizer({
          modelConfig: {
            transducer: { encoder: '/encoder.onnx', decoder: '/decoder.onnx', joiner: '/joiner.onnx' },
            tokens: '/tokens.txt', numThreads: 1, debug: 0, provider: 'cpu',
          },
          decodingMethod: 'greedy_search',
        }, M);
      });
    });
  }

  function handle(m, reply) {
    try {
      if (m.type === 'load') {
        var started = Date.now();
        load(m.base).then(
          function () { reply({ type: 'ready', ms: Date.now() - started }); },
          function (e) { reply({ type: 'failed', message: String((e && e.message) || e) }); }
        );
      } else if (m.type === 'clip') {
        if (!recogniser) { reply({ type: 'text', n: m.n, text: '', ms: 0, error: 'not loaded' }); return; }
        var t = Date.now();
        var stream = recogniser.createStream();
        stream.acceptWaveform(16000, m.samples);
        recogniser.decode(stream);
        var text = recogniser.getResult(stream).text || '';
        stream.free();
        reply({ type: 'text', n: m.n, text: text, ms: Date.now() - t });
      }
    } catch (e) {
      reply({ type: m.type === 'clip' ? 'text' : 'failed', n: m.n, text: '', error: String((e && e.message) || e), message: String((e && e.message) || e) });
    }
  }

  var inWorker = typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope;
  if (inWorker) self.onmessage = function (e) { handle(e.data, function (out) { self.postMessage(out); }); };
  else self.SbSpeechEngine = { post: handle };
})();

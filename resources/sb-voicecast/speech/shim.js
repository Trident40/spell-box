/* The speech engine is packaged for Node. In a page it only needs a small stand-in for Node's path module. */
var module = { exports: {} }; var exports = module.exports;
var require = function (name) {
  if (name !== 'path') throw new Error('not available in a page: ' + name);
  var normalize = function (p) {
    var abs = p.charAt(0) === '/', out = [];
    p.split('/').forEach(function (s) { if (!s || s === '.') return; if (s === '..') { if (out.length && out[out.length - 1] !== '..') out.pop(); else if (!abs) out.push('..'); } else out.push(s); });
    var r = (abs ? '/' : '') + out.join('/');
    return r || (abs ? '/' : '.');
  };
  var resolve = function () {
    var r = '';
    for (var i = arguments.length - 1; i >= 0 && r.charAt(0) !== '/'; i--) { if (arguments[i]) r = arguments[i] + (r ? '/' + r : ''); }
    if (r.charAt(0) !== '/') r = '/' + r;
    var n = normalize(r);
    return n.length > 1 && n.charAt(n.length - 1) === '/' ? n.slice(0, -1) : n;
  };
  var relative = function (from, to) {
    var a = resolve(from).split('/').filter(Boolean), b = resolve(to).split('/').filter(Boolean), i = 0;
    while (i < a.length && i < b.length && a[i] === b[i]) i++;
    return a.slice(i).map(function () { return '..'; }).concat(b.slice(i)).join('/');
  };
  var api = {
    isAbsolute: function (p) { return p.charAt(0) === '/'; },
    normalize: normalize,
    dirname: function (p) { var n = normalize(p), i = n.lastIndexOf('/'); return i < 0 ? '.' : i === 0 ? '/' : n.slice(0, i); },
    basename: function (p) { var n = normalize(p); return n === '/' ? '/' : n.slice(n.lastIndexOf('/') + 1); },
    join: function () { return normalize(Array.prototype.filter.call(arguments, Boolean).join('/')); },
    resolve: resolve, relative: relative,
  };
  api.posix = api;
  return api;
};

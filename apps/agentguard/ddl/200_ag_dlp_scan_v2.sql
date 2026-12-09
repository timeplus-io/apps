-- Generated from udf/ag_dlp.js by `make udf`. Edit the source, not this file.
CREATE OR REPLACE FUNCTION ag_dlp_scan_v2(texts array(string), names array(string), segments array(string), patterns array(string), labels array(string), packs array(string), allow array(string), canary array(string), send_names array(string), send_patterns array(string), local array(string), min_entropy float64, send_tool bool)
RETURNS array(string)
LANGUAGE JAVASCRIPT AS $$
// ag_dlp_scan: finds secrets in the texts of one event and says where each one goes
// (timeplus-io/apps#116). Source of ddl/096_ag_dlp_scan.sql (`make udf`).
//
//   ag_dlp_scan(texts, names, segments, patterns, labels, packs, allow, canary, egress, local, min_entropy)
//     texts, names   the fields of the event and what each is: 'result' (a tool returned it),
//                    'message' (the user or the model wrote it), 'command', 'content' (written to
//                    a file), 'args', 'url'
//     segments       the command's segments and pipelines, as ag_tool_extract writes them
//     patterns       regular expressions of secret values; the first capture group, if there is
//                    one, is the value
//     labels         for each pattern 'pack/Type' or 'pack/Type/entropy' (the value must also look
//                    random: Shannon entropy of min_entropy or more, a digit, no code characters)
//     packs          the packs that are on
//     allow, canary  exact values to ignore, and planted values that are always reported
//     egress, local  patterns of segments that send data out, and of targets that stay local
//   -> [flow, finding, finding, …]: flow is the highest of 'leaves', 'handled', 'seen', or ''.
//      A finding is JSON: flow, type, pack, fp (first 8 hex of the value's SHA-256), masked, where.
//
// The value itself is never returned: only its fingerprint and a masked form.

var AG_DLP_RE = {};
function agDlpRe(p, flags) {
  var k = flags + ':' + p;
  if (Object.prototype.hasOwnProperty.call(AG_DLP_RE, k)) return AG_DLP_RE[k];
  var re = null, body = p, f = flags;
  if (body.slice(0, 4) === '(?i)') { f += 'i'; body = body.slice(4); }
  try { if (body) re = new RegExp(body, f); } catch (e) { re = null; }
  AG_DLP_RE[k] = re;
  return re;
}

function agEntropy(s) {
  var n = s.length, c = {}, h = 0;
  for (var i = 0; i < n; i++) c[s[i]] = (c[s[i]] || 0) + 1;
  for (var k in c) { var p = c[k] / n; h -= p * Math.log(p) / Math.LN2; }
  return h;
}

// A stand-in, not a secret: ${VAR}, <your-key>, ****, xxxx, changeme, …
function agPlaceholder(v) {
  return /^\$\{?[A-Za-z_][A-Za-z0-9_]*\}?$/.test(v) || /^<.*>$/.test(v) || /^\[.*\]$/.test(v) || /\*{3,}|x{4,}|X{4,}|\.{3,}|•{2,}/.test(v) ||
    /change[-_]?me|example|redacted|placeholder|your[-_ ]|dummy|<hidden|not[-_]a[-_]|foobar|password123|^(test|none|null|true|false|undefined|secret|password|token)$/i.test(v) ||
    /^(.)\1+$/.test(v);
}

// A value that reads as code or a reference, not as a secret typed in.
function agCodeLike(v) {
  return /[()\[\]{}<>$`|\\]/.test(v) || /^[A-Za-z_]+([.:][A-Za-z_]+)+$/.test(v) || /^[A-Za-z_]+$/.test(v) || /^\/|^\.\.?\/|^~\//.test(v) || /^https?:/.test(v);
}

function agLuhn(d) {
  var s = 0, alt = false;
  for (var i = d.length - 1; i >= 0; i--) { var n = d.charCodeAt(i) - 48; if (alt) { n *= 2; if (n > 9) n -= 9; } s += n; alt = !alt; }
  return d.length >= 13 && s % 10 === 0;
}

function agSha256Hex8(str) {
  var K = [0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2];
  var bytes = [], i;
  for (i = 0; i < str.length; i++) {
    var c = str.charCodeAt(i);
    if (c < 0x80) bytes.push(c);
    else if (c < 0x800) bytes.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  var bits = bytes.length * 8;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) bytes.push(0);
  for (i = 7; i >= 0; i--) bytes.push(i > 3 ? 0 : (bits >>> (i * 8)) & 255);
  var H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19], w = new Array(64);
  function rr(x, n) { return (x >>> n) | (x << (32 - n)); }
  for (var o = 0; o < bytes.length; o += 64) {
    for (i = 0; i < 16; i++) w[i] = (bytes[o + i * 4] << 24) | (bytes[o + i * 4 + 1] << 16) | (bytes[o + i * 4 + 2] << 8) | bytes[o + i * 4 + 3];
    for (i = 16; i < 64; i++) {
      var s0 = rr(w[i - 15], 7) ^ rr(w[i - 15], 18) ^ (w[i - 15] >>> 3), s1 = rr(w[i - 2], 17) ^ rr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }
    var a = H[0], b = H[1], c2 = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
    for (i = 0; i < 64; i++) {
      var t1 = (h + (rr(e, 6) ^ rr(e, 11) ^ rr(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
      var t2 = ((rr(a, 2) ^ rr(a, 13) ^ rr(a, 22)) + ((a & b) ^ (a & c2) ^ (b & c2))) | 0;
      h = g; g = f; f = e; e = (d + t1) | 0; d = c2; c2 = b; b = a; a = (t1 + t2) | 0;
    }
    H[0] = (H[0] + a) | 0; H[1] = (H[1] + b) | 0; H[2] = (H[2] + c2) | 0; H[3] = (H[3] + d) | 0;
    H[4] = (H[4] + e) | 0; H[5] = (H[5] + f) | 0; H[6] = (H[6] + g) | 0; H[7] = (H[7] + h) | 0;
  }
  return ('00000000' + (H[0] >>> 0).toString(16)).slice(-8);
}

function agMask(v) {
  var one = v.replace(/\s+/g, ' ');
  var pem = /^-----BEGIN [A-Z ]+-----/.exec(one);
  if (pem) return pem[0] + ' ••••';
  if (one.length <= 8) return '••••';
  if (one.length <= 16) return one.slice(0, 2) + '••••';
  return one.slice(0, 4) + '••••' + one.slice(-2);
}

// The parts of a sending command where a credential is where it belongs: it logs in to the
// service it is for. A secret there is typed, not leaked.
function agStripAuth(seg) {
  return seg.replace(/(^|\s)(-u|--user|--proxy-user)[ =]\S+/g, ' ')
    .replace(/(-H|--header)[ =]?\S*(authorization|x-api-key|api-key|x-auth-token|cookie)\s*:\s*\S+(\s+\S+)?/gi, ' ')
    .replace(/(authorization|x-api-key)\s*:\s*(bearer|basic|token)?\s*\S+/gi, ' ')
    .replace(/:\/\/[^\s\/@:]+:[^\s\/@]+@/g, '://');
}

var AG_FLOW_RANK = { '': 0, seen: 1, handled: 2, leaves: 3 };

// The patterns of the commands that send (timeplus-io/apps#165), from the shared list "Sends data
// out": a program name sends as a segment of its own or after a pipe; a pattern is used as it is.
function agEgress(sendNames, sendPatterns) {
  var out = [];
  for (var i = 0; i < sendNames.length; i++) {
    if (!sendNames[i]) continue;
    var n = String(sendNames[i]).replace(/[.*+?^$}{()|[\]\\]/g, '\\$&');
    out.push('^(sudo )?' + n + '( |$)', '\\| (sudo )?' + n + '( |$)');
  }
  return out.concat(sendPatterns);
}

// The segments that send data somewhere that is not this machine.
function agSends(segments, egress, local) {
  var out = [];
  for (var s = 0; s < segments.length; s++) {
    var seg = segments[s], sends = false, stays = false;
    for (var e = 0; e < egress.length && !sends; e++) { var re = agDlpRe(egress[e], ''); if (re && re.test(seg)) sends = true; }
    if (!sends) continue;
    for (var l = 0; l < local.length && !stays; l++) { var rl = agDlpRe(local[l], ''); if (rl && rl.test(seg)) stays = true; }
    if (!stays) out.push(seg);
  }
  return out;
}

function agDlpScan(texts, names, segments, patterns, labels, packs, allow, canary, egress, local, minEntropy, sendTool) {
  var found = {}, order = [];
  function add(flow, type, pack, value, where) {
    var fp = agSha256Hex8(value), cur = found[fp];
    if (!cur) { found[fp] = { flow: flow, type: type, pack: pack, fp: fp, masked: agMask(value), where: where, value: value }; order.push(fp); }
    else {
      if (AG_FLOW_RANK[flow] > AG_FLOW_RANK[cur.flow]) { cur.flow = flow; cur.where = where; }
      if (cur.pack === 'key_value' && pack !== 'key_value') { cur.type = type; cur.pack = pack; }   // the named format says more
    }
  }
  // the segments that send data somewhere that is not this machine, without their login parts
  var sent = agSends(segments, egress, local).map(agStripAuth).join('\n');

  for (var t = 0; t < texts.length; t++) {
    var text = texts[t], name = names[t] || '';
    if (!text) continue;
    var base = name === 'result' || name === 'message' ? 'seen' : 'handled';
    for (var c = 0; c < canary.length; c++) if (canary[c] && text.indexOf(canary[c]) >= 0) add('leaves', 'Canary token', 'canary', canary[c], name);
    for (var p = 0; p < patterns.length; p++) {
      var lab = (labels[p] || '').split('/'), pack = lab[0], type = lab[1] || pack, needsEntropy = lab[2] === 'entropy';
      if (packs.indexOf(pack) < 0) continue;
      var rg = agDlpRe(patterns[p], 'g');
      if (!rg) continue;
      rg.lastIndex = 0;
      var m, guard = 0;
      while ((m = rg.exec(text)) && guard++ < 200) {
        if (m[0] === '') { rg.lastIndex++; continue; }
        var v = m[1] !== undefined ? m[1] : m[0];
        if (!v || allow.indexOf(v) >= 0 || agPlaceholder(v)) continue;
        if (needsEntropy && (v.length < 8 || agCodeLike(v) || !/[0-9]/.test(v) || agEntropy(v) < minEntropy)) continue;
        if (/card/i.test(type) && !agLuhn(v.replace(/[^0-9]/g, ''))) continue;
        var flow = base, where = name;
        if (name === 'command' && sent.indexOf(v) >= 0) { flow = 'leaves'; where = 'sent by a command'; }
        else if (sendTool && (name === 'args' || name === 'content' || name === 'command' || name === 'url')) { flow = 'leaves'; where = 'sent by a tool'; }
        else if (name === 'url') {
          var stay = false;
          for (var l2 = 0; l2 < local.length && !stay; l2++) { var r2 = agDlpRe(local[l2], ''); if (r2 && r2.test(text)) stay = true; }
          if (!stay && agStripAuth(text).indexOf(v) >= 0) { flow = 'leaves'; where = 'in a requested URL'; }
        } else if (name === 'message' && new RegExp('!\\[[^\\]]*\\]\\([^)]*' + v.replace(/[.*+?^()|[\]{}\\]/g, '.') + '[^)]*\\)').test(text)) {
          flow = 'leaves'; where = 'in an image URL';
        } else if (name === 'content') where = 'written to a file';
        else if (name === 'command' || name === 'args' || name === 'url') where = 'typed into a tool call';
        add(flow, type, pack, v, where);
      }
    }
  }
  var top = '', list = [];
  for (var i = 0; i < order.length && i < 20; i++) {
    var f = found[order[i]];
    if (AG_FLOW_RANK[f.flow] > AG_FLOW_RANK[top]) top = f.flow;
    list.push(JSON.stringify({ flow: f.flow, type: f.type, pack: f.pack, fp: f.fp, masked: f.masked, where: f.where }));
  }
  return [top].concat(list);
}

function ag_dlp_scan(texts, names, segments, patterns, labels, packs, allow, canary, egress, local, minEntropy) {
  return texts.map(function (x, i) {
    try { return agDlpScan(x, names[i], segments[i], patterns[i], labels[i], packs[i], allow[i], canary[i], egress[i], local[i], minEntropy[i]); }
    catch (err) { return ['']; }
  });
}

// rp-002 from 0.21.0 (#165): the commands that send are the shared list "Sends data out" (names and
// patterns), and `send_tool` says the tool sends what it is given (a secret in its arguments leaves).
function ag_dlp_scan_v2(texts, names, segments, patterns, labels, packs, allow, canary, sendNames, sendPatterns, local, minEntropy, sendTool) {
  return texts.map(function (x, i) {
    try { return agDlpScan(x, names[i], segments[i], patterns[i], labels[i], packs[i], allow[i], canary[i], agEgress(sendNames[i], sendPatterns[i]), local[i], minEntropy[i], !!sendTool[i]); }
    catch (err) { return ['']; }
  });
}

// The segments of a command that send data out of the machine: rp-002 reads a credential file given
// to one as sent (#165).
function ag_sends(segments, sendNames, sendPatterns, local) {
  return segments.map(function (x, i) {
    try { return agSends(x, agEgress(sendNames[i], sendPatterns[i]), local[i]); } catch (err) { return []; }
  });
}
$$

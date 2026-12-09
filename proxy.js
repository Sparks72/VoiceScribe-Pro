// ─────────────────────────────────────────────────────────────────
// Local Proxy Server v6
// Serves HTML tools and proxies DeepL, Gemini, Anthropic, OpenAI, Groq,
// xAI Grok and DeepSeek calls so CORS is not an issue from the browser.
//
// Usage:
//   node proxy.js [port]          default port: 3010
//   node proxy.js 8080
//
// Then open: http://localhost:3010
//
// V6 changes:
//   - ALL API keys now come from .env only. The browser never holds or
//     sends a key any more; keys sent in a request body are ignored.
//   - .env now WINS over Windows/system environment variables (v5 let an
//     old Windows OPENAI_API_KEY silently override .env). A warning is
//     printed when the two differ. BOM, CRLF and UTF-16 (Notepad
//     "Unicode") .env files are read correctly.
//   - Startup log shows the last 4 characters of every key and where it
//     came from, so you can compare it with the provider dashboard.
//   - 401/403 errors name the key that was rejected (…last4 + variable).
//   - New /proxy/llm: one route for Polish / Summarize / Translate with
//     any provider + model (openai, anthropic, gemini, grok, groq,
//     deepseek). Response is normalised to { text, usage }.
//   - New /proxy/groq-audio: Groq Whisper transcription with the .env key.
//   - New /proxy/openai-realtime-key: issues a short-lived (10 min)
//     OpenAI Realtime key so live streaming works without the real key
//     ever reaching the browser.
//   - New /proxy/status: which keys are loaded (last 4 chars only).
//   - Listens on 127.0.0.1 only (set HOST=0.0.0.0 in .env to allow other
//     devices) and refuses POSTs from web pages that are not local, so a
//     random website cannot spend your API credit through this proxy.
//
// V5 changes:
//   - OpenAI: newer models (gpt-5.x, o-series) refuse 'max_tokens' and a
//     custom temperature. The OpenAI routes now send max_completion_tokens
//     and only send temperature to models that still take it.
//   - Groq: default model llama-3.3-70b-versatile was retired by Groq
//     (Aug 2026, gave 404); default is now openai/gpt-oss-120b.
//
// V4: /proxy/openai and /proxy/groq (OpenAI sends no CORS headers).
// V3: /proxy/kdp multi-provider route + /kdp page.
// ─────────────────────────────────────────────────────────────────

'use strict';

var http  = require('http');
var https = require('https');
var fs    = require('fs');
var path  = require('path');

var VERSION = 'v6';
var HTML_FILE     = path.join(__dirname, 'voicescribe-with-server.html');
var KDP_HTML_FILE = path.join(__dirname, 'kdp-package-generator.html');

// ── Load .env (no external dependency) — .env WINS over system vars ─
var ENV_SOURCE = {};      // name -> '.env' | 'system'
var ENV_CONFLICTS = [];   // [{ name, system, file }]
(function loadEnv() {
  var envPath = path.join(__dirname, '.env');
  var raw;
  try { raw = fs.readFileSync(envPath); }
  catch (e) {
    if (fs.existsSync(envPath + '.txt')) {
      console.warn('  ! Found .env.txt — Windows added ".txt". Rename it to exactly ".env". Using it for now.');
      raw = fs.readFileSync(envPath + '.txt');
    } else {
      console.warn('  ! No .env file next to proxy.js (' + envPath + ') — only Windows environment variables will be used.');
      return;
    }
  }
  // Notepad "Unicode" saves UTF-16 LE with a BOM
  var text = (raw[0] === 0xff && raw[1] === 0xfe) ? raw.toString('utf16le') : raw.toString('utf8');
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  text.split(/\r?\n/).forEach(function(line) {
    line = line.trim();
    if (!line || line.charAt(0) === '#') return;
    var m = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m) return;
    var name = m[1], val = m[2].trim();
    var q = val.charAt(0);
    if ((q === '"' || q === "'") && val.length >= 2 && val.charAt(val.length - 1) === q) val = val.slice(1, -1);
    else val = val.replace(/\s+#.*$/, '');                     // inline comment
    val = val.replace(/[​-‍﻿\r\n]/g, '').trim(); // invisible copy/paste junk
    if (process.env[name] && process.env[name] !== val) {
      ENV_CONFLICTS.push({ name: name, system: process.env[name], file: val });
    }
    process.env[name] = val;
    ENV_SOURCE[name] = '.env';
  });
}());

var HOST = process.env.HOST || '127.0.0.1';
var PORT = parseInt(process.argv[2], 10) || parseInt(process.env.PORT, 10) || 3010;

// Provider -> accepted .env variable names (first one found wins)
var KEY_NAMES = {
  openai:    ['OPENAI_API_KEY'],
  anthropic: ['ANTHROPIC_API_KEY', 'CLAUDE_API_KEY'],
  gemini:    ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
  grok:      ['GROK_API_KEY', 'XAI_API_KEY'],
  groq:      ['GROQ_API_KEY'],
  deepseek:  ['DEEPSEEK_API_KEY'],
  deepl:     ['DEEPL_API_KEY']
};
var PROVIDER_LABEL = {
  openai: 'OpenAI', anthropic: 'Anthropic', gemini: 'Gemini', grok: 'xAI Grok',
  groq: 'Groq', deepseek: 'DeepSeek', deepl: 'DeepL'
};

function tail(k) { return k ? '…' + k.slice(-4) : ''; }

// { key, name, source } or null
function envKey(provider) {
  var names = KEY_NAMES[provider] || [];
  for (var i = 0; i < names.length; i++) {
    var v = process.env[names[i]];
    if (v) return { key: v, name: names[i], source: ENV_SOURCE[names[i]] || 'Windows environment' };
  }
  return null;
}
function missingKeyMsg(provider) {
  return (KEY_NAMES[provider] || ['?'])[0] + ' is not set in .env — add it next to proxy.js and restart the proxy';
}

function ts() { return new Date().toTimeString().slice(0, 8); }
function log() {
  var args = ['[' + ts() + ']'].concat(Array.prototype.slice.call(arguments));
  console.log.apply(console, args);
}

// ── Who may call us ───────────────────────────────────────────────
// Local pages (any port on localhost/127.0.0.1), file:// pages ("null")
// and non-browser tools (no Origin header). Everything else is refused,
// because every proxy route spends money with the keys in .env.
function originAllowed(origin) {
    if (!origin) return true;                 // non-browser tools (curl, scripts)
  if (origin === 'null') return false;      // file:// pages and sandboxed frames on other sites
  try {
    var h = new URL(origin).hostname;
    return h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h === '::1';
  } catch (e) { return false; }
}
function cors(req, res) {
  var origin = req.headers.origin;
  if (origin && originAllowed(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization,x-api-key,anthropic-version');
}

function sendJson(req, res, status, obj) {
  cors(req, res);
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(obj));
}
function badJson(req, res, why, status) {
  sendJson(req, res, status || 400, { error: { message: why || 'Bad JSON in request body' } });
}

// ── Forward a POST and pipe the answer straight back ─────────────
// keyInfo (optional) is only used to explain 401/403 in the log.
function proxyPost(req, res, targetUrl, headers, body, label, keyInfo) {
  var parsed  = new URL(targetUrl);
  var options = {
    hostname: parsed.hostname,
    port:     443,
    path:     parsed.pathname + parsed.search,
    method:   'POST',
    headers:  Object.assign({ 'Content-Length': Buffer.byteLength(body) }, headers)
  };
  var t0 = Date.now();
  log('→', label, parsed.hostname + parsed.pathname);

  var up = https.request(options, function(apiRes) {
    cors(req, res);
    var upstreamCT = apiRes.headers['content-type'] || 'application/json';
    res.writeHead(apiRes.statusCode, { 'Content-Type': upstreamCT });
    log('←', label, apiRes.statusCode, '(' + (Date.now() - t0) + 'ms)');
    if ((apiRes.statusCode === 401 || apiRes.statusCode === 403) && keyInfo) {
      log('✗', label, 'key rejected:', keyInfo.name, tail(keyInfo.key), 'from', keyInfo.source);
    }
    apiRes.pipe(res);
  });
  up.setTimeout(300000, function() { up.destroy(new Error('upstream timed out after 5 minutes')); });
  up.on('error', function(err) {
    log('✗', label, 'proxy error:', err.message);
    if (!res.headersSent) badJson(req, res, 'Proxy error: ' + err.message, 502);
  });
  up.write(body);
  up.end();
}

// ── Forward a POST and give the answer back as a Promise ─────────
function httpsPost(targetUrl, headers, body) {
  return new Promise(function(resolve, reject) {
    var parsed = new URL(targetUrl);
    var up = https.request({
      hostname: parsed.hostname, port: 443, path: parsed.pathname + parsed.search, method: 'POST',
      headers: Object.assign({ 'Content-Length': Buffer.byteLength(body) }, headers)
    }, function(apiRes) {
      var chunks = [];
      apiRes.on('data', function(c) { chunks.push(c); });
      apiRes.on('end', function() {
        var text = Buffer.concat(chunks).toString('utf8');
        var json = null;
        try { json = JSON.parse(text); } catch (e) { /* not JSON */ }
        resolve({ status: apiRes.statusCode, text: text, json: json });
      });
    });
    up.setTimeout(300000, function() { up.destroy(new Error('upstream timed out after 5 minutes')); });
    up.on('error', reject);
    up.write(body);
    up.end();
  });
}

function upstreamMessage(r) {
  var j = r.json;
  if (j) {
    if (j.error && typeof j.error === 'object' && j.error.message) return j.error.message;
    if (typeof j.error === 'string') return j.error;
    if (j.message) return j.message;
    if (Array.isArray(j) && j[0] && j[0].error && j[0].error.message) return j[0].error.message; // Gemini batch-style
  }
  return (r.text || '').slice(0, 300) || ('HTTP ' + r.status);
}

// ── Collect request body ─────────────────────────────────────────
function readRaw(req, limit, cb) {
  var chunks = [], size = 0, done = false;
  req.on('data', function(c) {
    size += c.length;
    if (size > limit && !done) { done = true; cb(new Error('Request too large')); req.destroy(); return; }
    chunks.push(c);
  });
  req.on('end', function() { if (!done) { done = true; cb(null, Buffer.concat(chunks)); } });
  req.on('error', function(e) { if (!done) { done = true; cb(e); } });
}
function readJson(req, res, cb) {
  readRaw(req, 60 * 1024 * 1024, function(err, buf) {
    if (err) return badJson(req, res, err.message, 413);
    var data;
    try { data = JSON.parse(buf.toString('utf8') || '{}'); } catch (e) { return badJson(req, res); }
    cb(data);
  });
}

// OpenAI reasoning models (gpt-5.x, o1/o3/o4…) only accept the default temperature
function openaiTakesTemperature(model) {
  return !/^(gpt-5|o\d)/i.test(model || '');
}
function openaiPayload(model, messages, maxTok, temp) {
  var p = { model: model, messages: messages || [], max_completion_tokens: maxTok };
  if (temp !== undefined && openaiTakesTemperature(model)) p.temperature = temp;
  return JSON.stringify(p);
}

// ── /proxy/llm — one text route for every provider ───────────────
// Body: { provider, model, messages[], max_tokens, temperature }
// Reply: { text, usage: { in, out }, provider, model }
function llmRequest(provider, model, messages, maxTok, temp, k) {
  var key = k.key;
  if (provider === 'openai') {
    return { url: 'https://api.openai.com/v1/chat/completions',
      headers: { 'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: openaiPayload(model, messages, maxTok, temp) };
  }
  if (provider === 'anthropic') {
    // Claude 5.x returns 400 for a non-default temperature, so none is sent.
    var system = messages.filter(function(m) { return m.role === 'system'; }).map(function(m) { return m.content; }).join('\n\n');
    var p = { model: model, max_tokens: maxTok,
      messages: messages.filter(function(m) { return m.role !== 'system'; }) };
    if (system) p.system = system;
    return { url: 'https://api.anthropic.com/v1/messages',
      headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'Content-Type': 'application/json' },
      body: JSON.stringify(p) };
  }
  if (provider === 'gemini') {
    var contents = messages.filter(function(m) { return m.role !== 'system'; }).map(function(m) {
      return { role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] };
    });
    var g = { contents: contents, generationConfig: { maxOutputTokens: maxTok } };
    if (temp !== undefined) g.generationConfig.temperature = temp;
    var sys = messages.filter(function(m) { return m.role === 'system'; }).map(function(m) { return m.content; }).join('\n\n');
    if (sys) g.systemInstruction = { parts: [{ text: sys }] };
    return { url: 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent',
      headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' },
      body: JSON.stringify(g) };
  }
  var base = { grok: 'https://api.x.ai/v1', groq: 'https://api.groq.com/openai/v1', deepseek: 'https://api.deepseek.com/v1' }[provider];
  if (!base) return null;
  var o = { model: model, messages: messages, max_tokens: maxTok };
  if (temp !== undefined) o.temperature = temp;
  return { url: base + '/chat/completions',
    headers: { 'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: JSON.stringify(o) };
}

function llmNormalise(provider, j) {
  if (provider === 'anthropic') {
    return {
      text: (j.content || []).filter(function(b) { return b.type === 'text'; }).map(function(b) { return b.text; }).join(''),
      usage: j.usage ? { in: j.usage.input_tokens || 0, out: j.usage.output_tokens || 0 } : null,
      stop: j.stop_reason
    };
  }
  if (provider === 'gemini') {
    var c = j.candidates && j.candidates[0];
    var parts = (c && c.content && c.content.parts) || [];
    var um = j.usageMetadata;
    return {
      text: parts.filter(function(p) { return p.text && !p.thought; }).map(function(p) { return p.text; }).join(''),
      usage: um ? { in: um.promptTokenCount || 0, out: (um.candidatesTokenCount || 0) + (um.thoughtsTokenCount || 0) } : null,
      stop: c && c.finishReason,
      blocked: j.promptFeedback && j.promptFeedback.blockReason
    };
  }
  var ch = j.choices && j.choices[0];
  return {
    text: (ch && ch.message && ch.message.content) || '',
    usage: j.usage ? { in: j.usage.prompt_tokens || 0, out: j.usage.completion_tokens || 0 } : null,
    stop: ch && ch.finish_reason
  };
}

function handleLlm(req, res) {
  readJson(req, res, function(data) {
    var provider = String(data.provider || '').toLowerCase();
    var model    = data.model;
    if (!PROVIDER_LABEL[provider] || provider === 'deepl') return badJson(req, res, 'Unknown provider: ' + provider);
    if (!model) return badJson(req, res, 'No model given');
    var k = envKey(provider);
    if (!k) return badJson(req, res, missingKeyMsg(provider), 401);
    var messages = Array.isArray(data.messages) ? data.messages : [{ role: 'user', content: String(data.prompt || '') }];
    var maxTok = parseInt(data.max_tokens, 10) || 16000;
    var r = llmRequest(provider, model, messages, maxTok, data.temperature, k);
    var label = 'llm[' + provider + '/' + model + ']';
    var t0 = Date.now();
    log('→', label);
    httpsPost(r.url, r.headers, r.body).then(function(up) {
      log('←', label, up.status, '(' + (Date.now() - t0) + 'ms)');
      if (up.status < 200 || up.status >= 300) {
        var msg = PROVIDER_LABEL[provider] + ' (' + model + '): ' + upstreamMessage(up);
        if (up.status === 401 || up.status === 403) {
          msg += ' — the key used was ' + k.name + ' ' + tail(k.key) + ' from ' + k.source + '.';
          log('✗', label, 'key rejected:', k.name, tail(k.key), 'from', k.source);
        }
        return badJson(req, res, msg, up.status);
      }
      if (!up.json) return badJson(req, res, PROVIDER_LABEL[provider] + ' returned something that is not JSON.', 502);
      var n = llmNormalise(provider, up.json);
      if (!n.text) {
        var why = n.blocked ? 'blocked (' + n.blocked + ')' : (n.stop ? 'stopped: ' + n.stop : 'empty answer');
        return badJson(req, res, PROVIDER_LABEL[provider] + ' (' + model + ') returned no text — ' + why + '.', 502);
      }
      sendJson(req, res, 200, { text: n.text, usage: n.usage, stop: n.stop, provider: provider, model: model });
    }).catch(function(err) {
      log('✗', label, err.message);
      badJson(req, res, 'Proxy error: ' + err.message, 502);
    });
  });
}

// ── /proxy/openai-realtime-key — short-lived key for live streaming ─
function handleRealtimeKey(req, res) {
  readJson(req, res, function(data) {
    var k = envKey('openai');
    if (!k) return badJson(req, res, missingKeyMsg('openai'), 401);
    var input = { format: { type: 'audio/pcm', rate: 24000 },
      transcription: { model: data.model || 'gpt-4o-transcribe' } };
    if (data.language) input.transcription.language = data.language;
    var full = JSON.stringify({ expires_after: { anchor: 'created_at', seconds: 600 },
      session: { type: 'transcription', audio: { input: input } } });
    var minimal = JSON.stringify({ expires_after: { anchor: 'created_at', seconds: 600 },
      session: { type: 'transcription' } });
    var headers = { 'Authorization': 'Bearer ' + k.key, 'Content-Type': 'application/json' };
    var url = 'https://api.openai.com/v1/realtime/client_secrets';
    log('→ realtime key', data.model || '');

    function done(up) {
      log('← realtime key', up.status);
      if (up.status < 200 || up.status >= 300) {
        var msg = 'OpenAI Realtime: ' + upstreamMessage(up);
        if (up.status === 401 || up.status === 403) msg += ' — the key used was ' + k.name + ' ' + tail(k.key) + ' from ' + k.source + '.';
        return badJson(req, res, msg, up.status);
      }
      var j = up.json || {};
      var value = j.value || (j.client_secret && j.client_secret.value);
      if (!value) return badJson(req, res, 'OpenAI Realtime returned no temporary key.', 502);
      sendJson(req, res, 200, { value: value, expires_at: j.expires_at || (j.client_secret && j.client_secret.expires_at) || null });
    }
    httpsPost(url, headers, full).then(function(up) {
      // If OpenAI rejects the detailed session, ask for a plain one — the
      // page sends session.update with the same settings after connecting.
      if (up.status === 400) return httpsPost(url, headers, minimal).then(done);
      done(up);
    }).catch(function(err) { badJson(req, res, 'Proxy error: ' + err.message, 502); });
  });
}

// ── /proxy/groq-audio — Whisper transcription, multipart passthrough ─
function handleGroqAudio(req, res) {
  var k = envKey('groq');
  if (!k) { req.resume(); return badJson(req, res, missingKeyMsg('groq'), 401); }
  var ct = req.headers['content-type'] || '';
  if (ct.indexOf('multipart/form-data') !== 0) { req.resume(); return badJson(req, res, 'Expected multipart/form-data'); }
  readRaw(req, 30 * 1024 * 1024, function(err, buf) {
    if (err) return badJson(req, res, err.message, 413);
    proxyPost(req, res, 'https://api.groq.com/openai/v1/audio/transcriptions',
      { 'Authorization': 'Bearer ' + k.key, 'Content-Type': ct }, buf, 'groq-audio', k);
  });
}

// ── /proxy/status — which keys are loaded (last 4 chars only) ────
function handleStatus(req, res) {
  var keys = {};
  Object.keys(KEY_NAMES).forEach(function(p) {
    var k = envKey(p);
    keys[p] = k ? { env: k.name, tail: tail(k.key), source: k.source } : { env: KEY_NAMES[p][0], tail: null, source: null };
  });
  sendJson(req, res, 200, { version: VERSION, keys: keys });
}

function serveFile(req, res, file, type, missingMsg) {
  fs.readFile(file, function(err, data) {
    cors(req, res);
    if (err) {
      log('✗', 'not found:', file);
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(missingMsg);
      return;
    }
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' });
    res.end(data);
  });
}

// ── Main server ───────────────────────────────────────────────────
var server = http.createServer(function(req, res) {
  var pathname = new URL(req.url, 'http://localhost').pathname;

  if (req.method === 'OPTIONS') {
    cors(req, res);
    res.writeHead(originAllowed(req.headers.origin) ? 204 : 403);
    res.end();
    return;
  }

  if (req.method === 'POST' && !originAllowed(req.headers.origin)) {
    log('✗ refused POST', pathname, 'from', req.headers.origin);
    req.resume();
    return badJson(req, res, 'This proxy only accepts requests from local pages.', 403);
  }

  // ── DeepL translate ─────────────────────────────────────────────
  if (req.method === 'POST' && pathname === '/proxy/deepl') {
    readJson(req, res, function(data) {
      var k = envKey('deepl');
      if (!k) return badJson(req, res, missingKeyMsg('deepl'), 401);
      var endpoint = k.key.trim().endsWith(':fx')
        ? 'https://api-free.deepl.com/v2/translate'
        : 'https://api.deepl.com/v2/translate';
      var payload = JSON.stringify({ text: data.text, target_lang: data.target_lang });
      proxyPost(req, res, endpoint, {
        'Authorization': 'DeepL-Auth-Key ' + k.key,
        'Content-Type':  'application/json'
      }, payload, 'deepl', k);
    });
    return;
  }

  // ── Gemini transcription ────────────────────────────────────────
  if (req.method === 'POST' && pathname === '/proxy/gemini') {
    readJson(req, res, function(data) {
      var k = envKey('gemini');
      if (!k) return badJson(req, res, missingKeyMsg('gemini'), 401);
      if (!data.audio) return badJson(req, res, 'Missing audio payload');
      var model = data.model || 'gemini-3-flash-preview';
      var mimeType = data.mimeType || 'audio/wav';
      var payload = JSON.stringify({
        contents: [{ parts: [
          { text: data.prompt || 'Transcribe this audio. Return only the spoken words.' },
          { inline_data: { mime_type: mimeType, data: data.audio } }
        ] }]
      });
      proxyPost(req, res, 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent',
        { 'x-goog-api-key': k.key, 'Content-Type': 'application/json' },
        payload, 'gemini[' + model + ',' + mimeType + ']', k);
    });
    return;
  }

  // ── Anthropic Claude (raw Messages API payload) ─────────────────
  if (req.method === 'POST' && pathname === '/proxy/anthropic') {
    readJson(req, res, function(data) {
      var k = envKey('anthropic');
      if (!k) return badJson(req, res, missingKeyMsg('anthropic'), 401);
      if (!data.payload) return badJson(req, res, 'Missing payload');
      proxyPost(req, res, 'https://api.anthropic.com/v1/messages', {
        'x-api-key':         k.key,
        'anthropic-version': '2023-06-01',
        'Content-Type':      'application/json'
      }, JSON.stringify(data.payload), 'anthropic[' + (data.payload.model || '?') + ']', k);
    });
    return;
  }

  // ── OpenAI chat completions ─────────────────────────────────────
  if (req.method === 'POST' && pathname === '/proxy/openai') {
    readJson(req, res, function(data) {
      var k = envKey('openai');
      if (!k) return badJson(req, res, missingKeyMsg('openai'), 401);
      var model = data.model || 'gpt-4o';
      var payload = openaiPayload(model, data.messages,
                                  data.max_completion_tokens || data.max_tokens || 16000,
                                  data.temperature);
      proxyPost(req, res, 'https://api.openai.com/v1/chat/completions', {
        'Authorization': 'Bearer ' + k.key,
        'Content-Type':  'application/json'
      }, payload, 'openai[' + model + ']', k);
    });
    return;
  }

  // ── Groq chat completions ───────────────────────────────────────
  if (req.method === 'POST' && pathname === '/proxy/groq') {
    readJson(req, res, function(data) {
      var k = envKey('groq');
      if (!k) return badJson(req, res, missingKeyMsg('groq'), 401);
      var model = data.model || 'openai/gpt-oss-120b';
      var payload = JSON.stringify({
        model:       model,
        messages:    data.messages || [],
        temperature: data.temperature !== undefined ? data.temperature : 0.1,
        max_tokens:  data.max_tokens || 4096
      });
      proxyPost(req, res, 'https://api.groq.com/openai/v1/chat/completions', {
        'Authorization': 'Bearer ' + k.key,
        'Content-Type':  'application/json'
      }, payload, 'groq[' + model + ']', k);
    });
    return;
  }

  if (req.method === 'POST' && pathname === '/proxy/llm')                 return handleLlm(req, res);
  if (req.method === 'POST' && pathname === '/proxy/groq-audio')          return handleGroqAudio(req, res);
  if (req.method === 'POST' && pathname === '/proxy/openai-realtime-key') return handleRealtimeKey(req, res);
  if (req.method === 'GET'  && pathname === '/proxy/status')              return handleStatus(req, res);

  // ── KDP Package Generator — multi-provider LLM (unchanged API) ──
  // Body: { provider, model, max_tokens, temperature, messages[] }
  if (req.method === 'POST' && pathname === '/proxy/kdp') {
    readJson(req, res, function(data) {
      var provider = (data.provider || 'anthropic').toLowerCase();
      var model    = data.model || 'claude-sonnet-4-6';
      var messages = data.messages || [];
      var maxTok   = data.max_tokens  || 2000;
      var temp     = data.temperature !== undefined ? data.temperature : 0.7;
      var k = envKey(provider);
      if (!PROVIDER_LABEL[provider] || provider === 'deepl') return badJson(req, res, 'Unknown provider: ' + provider);
      if (!k) return badJson(req, res, missingKeyMsg(provider));
      var endpoint, headers, payload;

      if (provider === 'anthropic') {
        endpoint = 'https://api.anthropic.com/v1/messages';
        headers  = { 'x-api-key': k.key, 'anthropic-version': '2023-06-01', 'Content-Type': 'application/json' };
        payload  = JSON.stringify({ model: model, max_tokens: maxTok, messages: messages });
      } else if (provider === 'openai') {
        endpoint = 'https://api.openai.com/v1/chat/completions';
        headers  = { 'Authorization': 'Bearer ' + k.key, 'Content-Type': 'application/json' };
        payload  = openaiPayload(model, messages, maxTok, temp);
      } else if (provider === 'gemini') {
        var contents = messages.map(function(m) {
          return { role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] };
        });
        endpoint = 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent';
        headers  = { 'x-goog-api-key': k.key, 'Content-Type': 'application/json' };
        payload  = JSON.stringify({ contents: contents, generationConfig: { maxOutputTokens: maxTok, temperature: temp } });
      } else {
        endpoint = { deepseek: 'https://api.deepseek.com/v1', grok: 'https://api.x.ai/v1', groq: 'https://api.groq.com/openai/v1' }[provider] + '/chat/completions';
        headers  = { 'Authorization': 'Bearer ' + k.key, 'Content-Type': 'application/json' };
        payload  = JSON.stringify({ model: model, max_tokens: maxTok, temperature: temp, messages: messages });
      }
      proxyPost(req, res, endpoint, headers, payload, 'kdp[' + provider + '/' + model + ']', k);
    });
    return;
  }

  if (req.method === 'GET' && pathname === '/kdp') {
    return serveFile(req, res, KDP_HTML_FILE, 'text/html; charset=utf-8',
      'kdp-package-generator.html not found — make sure it is in the same folder as proxy.js.');
  }
  if (req.method === 'GET' && pathname === '/ai-config.json') {
    return serveFile(req, res, path.join(__dirname, 'ai-config.json'), 'application/json',
      '{"error":"ai-config.json not found"}');
  }
  if (req.method === 'GET' && (pathname === '/' || pathname === '/voicescribe-with-server.html')) {
    return serveFile(req, res, HTML_FILE, 'text/html; charset=utf-8',
      'voicescribe-with-server.html not found — make sure proxy.js and the HTML file are in the same folder.');
  }

  cors(req, res);
  res.writeHead(404);
  res.end('Not found');
});

server.on('error', function(e) {
  if (e.code === 'EADDRINUSE') console.error('\n  Port ' + PORT + ' is already in use — is the proxy already running in another window?\n');
  else console.error(e);
  process.exit(1);
});

server.listen(PORT, HOST, function() {
  var shown = HOST === '0.0.0.0' ? 'localhost' : HOST;
  console.log('');
  console.log('  Local Proxy Server ' + VERSION + ' running');
  console.log('  ─────────────────────────────────────────');
  console.log('  VoiceScribe: http://' + shown + ':' + PORT);
  console.log('  KDP Tool:    http://' + shown + ':' + PORT + '/kdp');
  console.log('  Stop:        Ctrl+C');
  if (HOST === '0.0.0.0') console.log('  ! HOST=0.0.0.0 — other devices on your network can reach this proxy.');
  console.log('');
  console.log('  API keys (compare the last 4 characters with your provider dashboards):');
  Object.keys(KEY_NAMES).forEach(function(p) {
    var k = envKey(p);
    var label = (PROVIDER_LABEL[p] + '          ').slice(0, 10);
    console.log('    ' + label + (k ? k.name + ' ' + tail(k.key) + '  (' + k.source + ')' : '— not set (' + KEY_NAMES[p][0] + ')'));
  });
  ENV_CONFLICTS.forEach(function(c) {
    console.log('  ! ' + c.name + ' in the Windows environment (' + tail(c.system) + ') differs from .env (' + tail(c.file) + ') — using .env.');
  });
  console.log('');
});

#!/usr/bin/env node
// Socratic 1 on the owner's computer: writes replies with Muse Glimmer when the site asks for one (docs/SOCRATIC.md, 2026-12-17).
//   node scripts/glimmer-worker.mjs setup    → make this computer's key, start the program, and print the fingerprint to paste on the site
//   node scripts/glimmer-worker.mjs status   → is it running, is Glimmer loaded, the last lines of its log
//   node scripts/glimmer-worker.mjs stop     → stop it until the next setup or start
//   node scripts/glimmer-worker.mjs start    → start it again with the same key
//   node scripts/glimmer-worker.mjs run      → what the background job runs
// How it works: this program only ever calls out to the site's own server function; nothing can connect in to this computer. It asks for
// work, starts Glimmer when there is some (about 20 seconds), sends the reply back as it is written, and shuts Glimmer down after
// IDLE_MINUTES without work so the memory is free again. The Mac is kept awake only while a reply is being written.
// Conversations pass through memory only: nothing a student wrote is put in the log or in any file here.
// The key (~/.config/ohschemlabs/glimmer.key) opens only the four worker actions of the socratic function. The site stores its SHA-256
// fingerprint, never the key. The job runs a COPY of this script outside Dropbox, as the backup schedule does.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const FN = process.env.GLIMMER_FN || 'https://nioebkjtrweyxvboajyv.supabase.co/functions/v1/socratic';
const APIKEY = 'sb_publishable_jN60UhZRWeZupyJKAgVvSQ_ba9u6OYt';   // the site's public key, the same one every visitor's browser has
const CONF = process.env.GLIMMER_CONF || path.join(os.homedir(), '.config', 'ohschemlabs');
const KEYFILE = path.join(CONF, 'glimmer.key'), DIR = path.join(CONF, 'glimmer'), LOG = path.join(DIR, 'glimmer.log');
const LABEL = 'com.ohschemlabs.glimmer', PLIST = path.join(os.homedir(), 'Library', 'LaunchAgents', LABEL + '.plist');
const AI = path.join(os.homedir(), 'LocalAI'), PORT = Number(process.env.GLIMMER_PORT) || 8098, LLAMA = `http://127.0.0.1:${PORT}`;
const MODEL = path.join(AI, 'models', 'muse-glimmer', 'Muse-Glimmer-30B-KQuant-17GB-Q4_K_M.gguf'), DRAFT = path.join(AI, 'models', 'muse-glimmer', 'dflash-Muse-Glimmer-30B-Q4_K_M.gguf');
const IDLE_MINUTES = Number(process.env.GLIMMER_IDLE_MINUTES) || 15;
const SELF = fileURLToPath(import.meta.url), INSTALLED = path.join(DIR, 'glimmer-worker.mjs');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const fingerprint = key => crypto.createHash('sha256').update(key).digest('hex');
const readKey = () => fs.readFileSync(KEYFILE, 'utf8').trim();
function log(line) {
  fs.mkdirSync(DIR, { recursive: true });
  try { if (fs.statSync(LOG).size > 1e6) fs.renameSync(LOG, LOG + '.old'); } catch (e) { /* no log yet */ }
  fs.appendFileSync(LOG, `${new Date().toISOString()}  ${line}\n`);
}
function llamaBinary() {   // the newest llama.cpp build in ~/LocalAI/llama.cpp
  const root = path.join(AI, 'llama.cpp'), builds = fs.existsSync(root) ? fs.readdirSync(root).filter(d => fs.existsSync(path.join(root, d, 'llama-server'))) : [];
  builds.sort((a, b) => (parseInt(b.replace(/\D+/g, ''), 10) || 0) - (parseInt(a.replace(/\D+/g, ''), 10) || 0));
  return builds.length ? path.join(root, builds[0], 'llama-server') : null;
}

/* ---------- Glimmer itself ---------- */
let llama = null, phase = 'idle', lastWork = 0;
async function startLlama(tick) {
  if (llama && llama.exitCode === null && !llama.killed) return;
  const bin = llamaBinary(); if (!bin) throw new Error('llama.cpp was not found in ~/LocalAI/llama.cpp');
  if (!fs.existsSync(MODEL)) throw new Error('the Glimmer model file was not found in ~/LocalAI/models');
  phase = 'loading'; const t0 = Date.now();
  const args = ['-m', MODEL, ...(fs.existsSync(DRAFT) ? ['-md', DRAFT, '-ngld', '99'] : []), '-a', 'muse-glimmer', '-ngl', '99', '-c', '49152', '-np', '1', '--cache-ram', '2048', '--host', '127.0.0.1', '--port', String(PORT), '--jinja', '--no-webui'];
  const p = llama = spawn(bin, args, { stdio: 'ignore' });   // its output is thrown away, so no conversation can end up in a log
  p.on('error', e => log('Glimmer could not start: ' + e.message));
  p.on('exit', code => { if (llama === p) { llama = null; phase = 'idle'; } if (code) log(`Glimmer stopped by itself (code ${code})`); });
  for (;;) {
    if (llama !== p) throw new Error('Glimmer stopped while loading');
    try { if ((await fetch(LLAMA + '/health', { signal: AbortSignal.timeout(2000) })).ok) break; } catch (e) { /* not up yet */ }
    if (Date.now() - t0 > 180000) { stopLlama(); throw new Error('Glimmer took more than 3 minutes to load'); }
    if (await tick()) return; await sleep(500);
  }
  log(`Glimmer loaded in ${Math.round((Date.now() - t0) / 1000)} s`);
}
function stopLlama() { if (llama) { const p = llama; llama = null; p.kill('SIGTERM'); setTimeout(() => { if (p.exitCode === null) p.kill('SIGKILL'); }, 5000).unref(); } phase = 'idle'; }

// One request to Glimmer. onText gets the reply so far, onRead the share of the conversation it has read; stop() true ends it early.
async function ask(request, { onText, onRead, signal } = {}) {
  const t0 = Date.now(); let raw = '', first = 0, usage = null, timings = null;
  const r = await fetch(LLAMA + '/v1/chat/completions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal, body: JSON.stringify({ ...request, stream: true, stream_options: { include_usage: true }, return_progress: true, cache_prompt: true }) });
  if (!r.ok) throw new Error(`Glimmer answered ${r.status}`);   // never the body: it can quote the conversation
  const dec = new TextDecoder(); let buf = '';
  for await (const chunk of r.body) {
    buf += dec.decode(chunk, { stream: true });
    let i; while ((i = buf.indexOf('\n')) >= 0) {
      const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!l.startsWith('data: ') || l === 'data: [DONE]') continue;
      let d; try { d = JSON.parse(l.slice(6)); } catch (e) { continue; }
      if (d.error) throw new Error('Glimmer reported an error');
      if (d.prompt_progress && onRead) { const q = d.prompt_progress, todo = q.total - (q.cache || 0); onRead(todo > 0 ? 100 * (q.processed - (q.cache || 0)) / todo : 100); }
      const x = d.choices?.[0]?.delta?.content;
      if (x) { if (!first) first = Date.now() - t0; raw += x; if (onText) onText(raw); }
      if (d.usage) usage = d.usage; if (d.timings) timings = d.timings;
    }
  }
  return { raw, usage: { input_tokens: usage?.prompt_tokens, output_tokens: usage?.completion_tokens, read_tokens: timings?.prompt_n, first_ms: first, total_ms: Date.now() - t0 } };
}

/* ---------- the site ---------- */
async function site(action, body, ms = 45000) {
  const r = await fetch(FN, { method: 'POST', signal: AbortSignal.timeout(ms), headers: { 'Content-Type': 'application/json', apikey: APIKEY, 'x-worker-key': readKey() }, body: JSON.stringify({ action, phase, ...body }) });
  let d = null; try { d = await r.json(); } catch (e) { /* not json */ }
  if (!r.ok) { const e = new Error(`site answered ${r.status}`); e.status = r.status; throw e; }
  return d || {};
}
async function siteRetry(action, body) {   // a finished reply is worth a few more tries
  for (let i = 0; ; i++) { try { return await site(action, body); } catch (e) { if (i >= 5 || e.status === 400 || e.status === 401) throw e; await sleep(1000 * 2 ** i); } }
}
async function work(job) {
  const t0 = Date.now(), stop = new AbortController(); let text = '', read = null, sentText = '', sentRead = null, sentAt = 0, gone = false, sending = false, over = false;
  const tick = async () => {   // passes on what is new about once a second, and a sign of life every 5 seconds
    if (gone || sending) return gone;
    const news = text !== sentText || read !== sentRead;
    if (Date.now() - sentAt < (news ? 900 : 5000)) return gone;
    sending = true; const a = text, b = read; sentAt = Date.now();
    try { const r = await site('worker-progress', { job_id: job.id, text: a, read_pct: b }, 15000); sentText = a; sentRead = b; if (r.gone) { gone = true; stop.abort(); } } catch (e) { /* the next tick tries again */ }
    sending = false; return gone;
  };
  const pump = (async () => { while (!over && !gone) { await tick(); await sleep(250); } })();
  const awake = spawn('/usr/bin/caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore' }); awake.on('error', () => {});
  try {
    await startLlama(async () => gone); if (gone) return;
    phase = 'busy';
    const a = await ask(job.request, { signal: stop.signal, onText: t => { text = t; }, onRead: p => { read = Math.round(p); } });
    over = true; await pump; if (gone) return;
    let r = await siteRetry('worker-done', { job_id: job.id, raw: a.raw, usage: a.usage });
    if (r.ask) {   // the one question about whether the answer was accepted
      let verdict = null;
      const life = setInterval(() => { site('worker-progress', { job_id: job.id }, 15000).catch(() => {}); }, 5000);
      try { verdict = JSON.parse((await ask(r.ask, {})).raw).verdict; } catch (e) { log('the follow-up question got no usable answer'); } finally { clearInterval(life); }
      r = await siteRetry('worker-done', { job_id: job.id, raw: a.raw, usage: a.usage, verdict });
    }
    log(`${job.kind}: ${a.usage.output_tokens ?? '?'} tokens written, ${a.usage.read_tokens ?? '?'} read, first words after ${(a.usage.first_ms / 1000).toFixed(1)} s, ${((Date.now() - t0) / 1000).toFixed(1)} s in all${r.gone ? ' (no longer wanted)' : ''}`);
  } catch (e) {
    if (gone) { log(`${job.kind}: called off by the student`); return; }
    log(`${job.kind} failed: ${e.message}`);
    over = true; try { await siteRetry('worker-fail', { job_id: job.id }); } catch (e2) { /* the site hands the job out again when this program asks for work */ }
  } finally { over = true; await pump; awake.kill(); phase = llama ? 'ready' : 'idle'; lastWork = Date.now(); }
}
async function run() {
  if (!fs.existsSync(KEYFILE)) { log('no key yet: run setup'); await sleep(60000); process.exit(1); }
  for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(s, () => { log('stopped'); const p = llama; stopLlama(); if (p && p.exitCode === null) { p.on('exit', () => process.exit(0)); setTimeout(() => process.exit(0), 6000); } else process.exit(0); });
  process.on('exit', () => { if (llama) llama.kill('SIGKILL'); });
  log('started'); let fresh = true, bad = 0, told = '';
  for (;;) {
    if (llama && Date.now() - lastWork > IDLE_MINUTES * 60000) { stopLlama(); log(`Glimmer shut down after ${IDLE_MINUTES} minutes without work`); }
    try {
      const r = await site('worker-next', { fresh }); fresh = false;
      if (told) { log('connected to the site again'); told = ''; } bad = 0;
      if (r.job) await work(r.job);
    } catch (e) {
      const why = e.status === 401 ? 'the site does not know this computer\'s key; paste the fingerprint on the Socratic 1 page' : `cannot reach the site (${e.status || e.cause?.code || e.name})`;
      if (why !== told) { log(why); told = why; }
      await sleep(Math.min(60, 5 * 2 ** Math.min(bad++, 4)) * 1000);
    }
  }
}

/* ---------- the background job ---------- */
const dom = `gui/${process.getuid()}`;
const loaded = () => spawnSync('/bin/launchctl', ['print', `${dom}/${LABEL}`], { encoding: 'utf8' }).status === 0;
function start() {
  if (!fs.existsSync(KEYFILE)) { console.error('No key yet. Run: node scripts/glimmer-worker.mjs setup'); process.exit(1); }
  fs.mkdirSync(DIR, { recursive: true }); fs.mkdirSync(path.dirname(PLIST), { recursive: true });
  if (SELF !== INSTALLED) fs.copyFileSync(SELF, INSTALLED);
  const x = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  fs.writeFileSync(PLIST, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key><array><string>${x(process.execPath)}</string><string>${x(INSTALLED)}</string><string>run</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>ExitTimeOut</key><integer>10</integer>
  <key>StandardOutPath</key><string>/dev/null</string>
  <key>StandardErrorPath</key><string>${x(path.join(DIR, 'launchd.log'))}</string>
</dict></plist>
`);
  spawnSync('/bin/launchctl', ['bootout', `${dom}/${LABEL}`]);
  let r; for (let i = 0; i < 10; i++) { r = spawnSync('/bin/launchctl', ['bootstrap', dom, PLIST], { encoding: 'utf8' }); if (r.status === 0) break; spawnSync('/bin/sleep', ['1']); }   // the old copy may need a moment to finish
  if (r.status !== 0) { console.error('launchctl could not start the job: ' + (r.stderr || '').trim()); process.exit(1); }
}
function setup() {
  if (!llamaBinary() || !fs.existsSync(MODEL)) { console.error('Glimmer is not in ~/LocalAI on this computer, so there is nothing to run yet.'); process.exit(1); }
  fs.mkdirSync(CONF, { recursive: true, mode: 0o700 });
  if (!fs.existsSync(KEYFILE)) fs.writeFileSync(KEYFILE, 'glw_' + crypto.randomBytes(32).toString('base64url') + '\n', { mode: 0o600 });
  start();
  console.log(`The program is running and will start by itself when you log in.\n\nPaste this fingerprint on the site (Widgets, Socratic 1, "This computer's fingerprint"), then Save:\n\n${fingerprint(readKey())}\n\nThe key itself stays in ${KEYFILE}. Do not paste it anywhere.`);
}
async function status() {
  console.log(`program: ${loaded() ? 'running' : 'NOT running: node scripts/glimmer-worker.mjs start'}`);
  let up = false; try { up = (await fetch(LLAMA + '/health', { signal: AbortSignal.timeout(1500) })).ok; } catch (e) { /* not loaded */ }
  console.log(`Glimmer: ${up ? 'loaded' : 'not loaded (it loads when a message arrives)'}`);
  if (fs.existsSync(KEYFILE)) console.log(`fingerprint: ${fingerprint(readKey())}`);
  if (fs.existsSync(LOG)) { console.log('last lines of the log:'); for (const l of fs.readFileSync(LOG, 'utf8').trim().split('\n').slice(-8)) console.log('  ' + l); }
}
function stop() { spawnSync('/bin/launchctl', ['bootout', `${dom}/${LABEL}`]); if (fs.existsSync(PLIST)) fs.rmSync(PLIST); console.log('stopped. It will not start at login until you run: node scripts/glimmer-worker.mjs start'); }

const cmd = process.argv[2];
if (cmd === 'run') await run(); else if (cmd === 'setup') setup(); else if (cmd === 'start') { start(); await status(); } else if (cmd === 'stop') stop(); else if (cmd === 'status') await status();
else { console.error('Usage: node scripts/glimmer-worker.mjs setup | status | stop | start'); process.exit(1); }

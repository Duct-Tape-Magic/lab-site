#!/usr/bin/env node
// A copy of every lab on the owner's Mac, in the same folders as the site (owner, 2026-12-24: "a folder on my computer that holds
// the lab files by the folder structure of the site … a recurring task that runs weekly"). He gives it to Claude as context when
// writing new labs or bringing in-progress ones to the format of the finished ones.
//   node scripts/lab-mirror.mjs            → update the folder now
//   node scripts/lab-mirror.mjs install    → update it now and every EVERY_DAYS days from here on (macOS launchd job)
//   node scripts/lab-mirror.mjs status     → is the schedule running, when was the last update, the last lines of its log
//   node scripts/lab-mirror.mjs remove     → stop the schedule (the folder stays)
//   node scripts/lab-mirror.mjs run        → what the schedule runs: update if one is due
// One way only: site → folder. Nothing here writes to the site. It reads four tables (folders, labs, lab_content, attachments)
// and the labs' own pictures and attached files: never a table or a bucket path that holds student work.
// The folder is in the home folder, not in Dropbox and not in the repo: it holds answer keys and admin notes, and a background
// job is not reliably allowed to write inside Dropbox. Like the backup job, the schedule runs a copy of this script kept in
// ~/.config/ohschemlabs/lab-mirror, refreshed whenever the script is run from the project.
// The owner's own files are safe: only files this script wrote (listed in .mirror.json with a hash) are replaced or removed, and
// one he has edited is first set aside as "<name> (my copy <date>)".
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { URL_BASE, loadKey, headers, fetchAll } from './backup-lib.mjs';

const ROOT = process.env.LAB_MIRROR_DIR || path.join(os.homedir(), 'Lab Site Labs');
const EVERY_DAYS = 7;
const HERE = path.dirname(fileURLToPath(import.meta.url));
const LABEL = 'com.ohschemlabs.labmirror';
const INSTALLED = path.join(os.homedir(), '.config', 'ohschemlabs', 'lab-mirror');
const PLIST = path.join(os.homedir(), 'Library', 'LaunchAgents', LABEL + '.plist');
const LOG = path.join(INSTALLED, 'schedule.log');
const FILES = ['backup-lib.mjs', 'lab-mirror.mjs'];
const STATE = path.join(ROOT, '.mirror.json');
const FORMAT_URL = 'https://raw.githubusercontent.com/Duct-Tape-Magic/lab-site/main/docs/LAB-FORMAT.md';
const BUCKETS = ['lab-files-public', 'lab-files-private'];

const hash = buf => crypto.createHash('sha256').update(buf).digest('hex');
const scrub = s => String(s).replace(/sb_secret_[A-Za-z0-9_-]+/g, '[key]').replace(/eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_.-]+/g, '[key]');
const localDay = (d = new Date()) => d.toLocaleDateString('en-CA');   // YYYY-MM-DD
const readState = () => { try { return JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch (e) { return { files: {} }; } };
const cleanName = s => (String(s || '').replace(/\s*:\s*/g, ' - ').replace(/[/\\]/g, '-').replace(/[\x00-\x1f]/g, '').replace(/\s+/g, ' ').trim().replace(/^\.+/, '') || 'Untitled').slice(0, 120).trim();
const inside = rel => { const p = path.resolve(ROOT, rel); if (!p.startsWith(path.resolve(ROOT) + path.sep)) throw new Error('refusing a path outside the folder: ' + rel); return p; };

async function getFile(key, objPath) {   // a picture or attachment of a lab
  if (!objPath.startsWith('labs/')) throw new Error('not a lab file: ' + objPath);   // students' photos live under photos/
  let status = 0;
  for (const b of BUCKETS) {
    const r = await fetch(`${URL_BASE}/storage/v1/object/${b}/${objPath.split('/').map(encodeURIComponent).join('/')}`, { headers: headers(key) });
    if (r.ok) return Buffer.from(await r.arrayBuffer());
    status = r.status;
  }
  throw new Error(`HTTP ${status}`);
}

export async function sync() {
  const key = loadKey();
  // Everything the site has is read before anything on disk changes, so a run that fails part-way leaves the folder as it was.
  const [folders, labs, contents, attachments] = await Promise.all(['folders', 'labs', 'lab_content', 'attachments'].map(t => fetchAll(key, t)));
  if (!labs.length || !contents.length) throw new Error('the site returned no labs, so nothing was changed');
  const prev = readState(), warnings = [], want = new Map(), taken = new Set();   // want: path in the folder → { buf, src }
  const claim = (dir, name, ext) => { let n = 1, rel; do { rel = path.join(dir, name + (n > 1 ? ` (${n})` : '') + ext); n++; } while (taken.has(rel.toLowerCase())); taken.add(rel.toLowerCase()); return rel; };   // the Mac does not tell "A.md" from "a.md"
  const bySite = label => (a, b) => ((a.sort_order || 0) - (b.sort_order || 0)) || String(a[label]).localeCompare(String(b[label])) || String(a.id).localeCompare(String(b.id));
  const contentOf = new Map(contents.map(c => [c.lab_id, c])), folderIds = new Set(folders.map(f => f.id));
  const dirs = [], index = [];
  claim('', '_INDEX', '.md'); claim('', 'LAB-FORMAT', '.md');

  const fileFor = async (rel, src) => {   // uploads never change under one path, so one already here is not fetched again
    const old = prev.files[rel], p = inside(rel);
    if (old && old.src === src && fs.existsSync(p) && hash(fs.readFileSync(p)) === old.hash) { want.set(rel, { hash: old.hash, src }); return true; }
    try { want.set(rel, { buf: await getFile(key, src), src }); return true; }
    catch (e) { if (old && fs.existsSync(p)) want.set(rel, { keep: old }); warnings.push(`could not fetch ${rel}: ${e.message}`); return false; }
  };
  const walk = async (parent, dir, trail) => {
    index.push({ trail, rows: [] }); const here = index.at(-1);
    for (const lab of labs.filter(l => (folderIds.has(l.folder_id) ? l.folder_id : null) === parent).sort(bySite('title'))) {
      const c = contentOf.get(lab.id) || {}, text = c.content || '', html = c.format !== 'labtags';
      const rel = claim(dir, cleanName(lab.title), html ? '.html' : '.md');
      if (text.trim()) want.set(rel, { buf: Buffer.from(text, 'utf8') });
      const pics = [...new Set([...text.matchAll(/labs\/l-[A-Za-z0-9_-]+\/[A-Za-z0-9._%-]+/g)].map(m => m[0]).concat([lab.cover_path], c.media || []).filter(p => typeof p === 'string' && p.startsWith('labs/')))];
      const fdir = rel.replace(/\.(md|html)$/, '') + ' files'; let n = 0;
      for (const p of pics) if (await fileFor(claim(fdir, path.basename(p, path.extname(p)), path.extname(p)), p)) n++;   // keeps the name used in \figure{…}
      for (const a of attachments.filter(a => a.lab_id === lab.id).sort(bySite('name'))) { const nm = cleanName(a.name), ext = path.extname(nm) || path.extname(a.path); if (await fileFor(claim(fdir, path.basename(nm, path.extname(nm)), ext), a.path)) n++; }
      here.rows.push({ title: lab.title, rel: text.trim() ? rel : null, status: lab.status, html, files: n, updated: String(lab.updated_at || '').slice(0, 10) });
    }
    for (const f of folders.filter(f => (folderIds.has(f.parent_id) ? f.parent_id : null) === parent).sort(bySite('name'))) {
      const d = claim(dir, cleanName(f.name), ''); dirs.push(d); await walk(f.id, d, [...trail, f.name]);
    }
  };
  await walk(null, '', []);

  try { const r = await fetch(FORMAT_URL); if (!r.ok) throw new Error('HTTP ' + r.status); want.set('LAB-FORMAT.md', { buf: Buffer.from(await r.arrayBuffer()) }); }
  catch (e) { if (prev.files['LAB-FORMAT.md']) want.set('LAB-FORMAT.md', { keep: prev.files['LAB-FORMAT.md'] }); warnings.push('could not refresh LAB-FORMAT.md: ' + e.message); }

  const link = rel => rel.split(path.sep).map(encodeURIComponent).join('/').replace(/\(/g, '%28').replace(/\)/g, '%29'), cell = s => String(s).replace(/\|/g, '\\|');
  want.set('_INDEX.md', { buf: Buffer.from(`# Labs on ohschemlabs.com

Copied from the site on ${localDay()}. This folder follows the site and is updated every ${EVERY_DAYS} days; changes made here do not reach the site.

- Each lab is one file holding exactly the text in the site's editor (\`.md\`: the lab format, described in [LAB-FORMAT.md](LAB-FORMAT.md); \`.html\`: a page written in the rich-text editor).
- A lab's pictures and attached files are in the folder "<lab name> files". A picture's file name is the last part of the path in its \`\\figure{…}\`.
- "published" and "draft" are the lab's status on the site. Labs being worked on are in "In Progress Labs", whatever their status.
- A lab file you edit here is set aside as "<name> (my copy <date>)" at the next update. Files you add yourself are left alone.

${index.filter(s => s.rows.length).map(s => `## ${s.trail.length ? s.trail.join(' / ') : 'Top level (no folder)'}

| Lab | Status | Format | Pictures and files | Last changed |
|---|---|---|---|---|
${s.rows.map(r => `| ${r.rel ? `[${cell(r.title)}](${link(r.rel)})` : cell(r.title) + ' (no text on the site yet)'} | ${r.status} | ${r.html ? 'rich text' : 'lab format'} | ${r.files || ''} | ${r.updated} |`).join('\n')}`).join('\n\n')}
`, 'utf8') });

  // ---- Write ----
  fs.mkdirSync(ROOT, { recursive: true });
  const next = {}, n = { added: 0, changed: 0, same: 0, removed: 0, aside: 0 };
  const setAside = (rel, p) => { const ext = path.extname(p), base = p.slice(0, p.length - ext.length); let i = 1, to; do { to = `${base} (my copy ${localDay()}${i > 1 ? ' ' + i : ''})${ext}`; i++; } while (fs.existsSync(to)); fs.renameSync(p, to); n.aside++; warnings.push(`you had changed ${rel}; your version is kept as ${path.basename(to)}`); };
  for (const d of dirs) fs.mkdirSync(inside(d), { recursive: true });
  for (const [rel, w] of want) {
    const p = inside(rel);
    if (w.keep) { next[rel] = w.keep; n.same++; continue; }
    const h = w.hash || hash(w.buf), now = fs.existsSync(p) ? hash(fs.readFileSync(p)) : null;
    next[rel] = w.src ? { hash: h, src: w.src } : { hash: h };
    if (now === h) { n.same++; continue; }
    if (now && rel !== '_INDEX.md' && now !== prev.files[rel]?.hash) setAside(rel, p);
    fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, w.buf);
    if (rel !== '_INDEX.md') { if (now) n.changed++; else n.added++; }
  }
  const keepDirs = new Set(dirs.map(d => inside(d)));
  const wanted = new Set(Object.keys(next).map(r => r.toLowerCase()));   // a rename that only changes capitals is the same file on a Mac
  for (const rel of Object.keys(prev.files)) {   // gone from the site, renamed or moved there
    if (wanted.has(rel.toLowerCase())) continue;
    const p = inside(rel); if (!fs.existsSync(p)) continue;
    if (hash(fs.readFileSync(p)) !== prev.files[rel].hash) setAside(rel, p); else { fs.rmSync(p); n.removed++; }
  }
  for (const d of [...new Set([...(prev.dirs || []), ...Object.keys(prev.files).map(r => path.dirname(r))])].filter(d => d && d !== '.').sort((a, b) => b.length - a.length)) {   // folders left empty, deepest first
    const p = inside(d); if (keepDirs.has(p) || !fs.existsSync(p)) continue;
    const left = fs.readdirSync(p).filter(x => x !== '.DS_Store'); if (!left.length) fs.rmSync(p, { recursive: true });
  }
  fs.writeFileSync(STATE, JSON.stringify({ updated: new Date().toISOString(), dirs, files: next }, null, 1));
  return { labs: labs.length, folders: folders.length, ...n, warnings };
}

// ---- The schedule ----
function log(line) { fs.mkdirSync(INSTALLED, { recursive: true }); fs.appendFileSync(LOG, `${new Date().toISOString()}  ${scrub(line)}\n`); console.log(scrub(line)); }
const say = r => `${r.labs} labs in ${r.folders} folders: ${r.added} file(s) added, ${r.changed} changed, ${r.removed} removed, ${r.same} unchanged`;
const ageDays = () => { const t = Date.parse(readState().updated || ''); return Number.isNaN(t) ? Infinity : (Date.now() - t) / 864e5; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function run() {
  if (ageDays() < EVERY_DAYS - 0.25) return;   // checked daily, so a week that finds the Mac off or offline is caught up the next day
  for (let attempt = 1; attempt <= 4; attempt++) {   // the Mac may have just woken with no network yet
    try { const r = await sync(); log(say(r)); r.warnings.forEach(w => log('  NOTE: ' + w)); return; }
    catch (e) { log(`update attempt ${attempt} failed: ${String(e.message).slice(0, 200)}`); if (attempt < 4) await sleep(90000); }
  }
  spawnSync('/usr/bin/osascript', ['-e', 'display notification "The weekly update of the lab folder failed. It tries again tomorrow." with title "Lab Site Labs"'], { timeout: 10000 });
  process.exitCode = 1;
}
function refreshInstalled() {
  if (HERE === INSTALLED || !fs.existsSync(path.join(INSTALLED, 'lab-mirror.mjs'))) return;
  for (const f of FILES) fs.copyFileSync(path.join(HERE, f), path.join(INSTALLED, f));
}
function status() {
  const on = spawnSync('/bin/launchctl', ['print', `gui/${process.getuid()}/${LABEL}`]).status === 0, a = ageDays();
  console.log(`schedule: ${on ? `running (checks daily at 17:15 and at login, updates every ${EVERY_DAYS} days)` : 'NOT running: node scripts/lab-mirror.mjs install'}`);
  console.log(`folder: ${ROOT}, ${a === Infinity ? 'never updated' : `last updated ${a.toFixed(1)} days ago`}`);
  if (fs.existsSync(LOG)) for (const l of fs.readFileSync(LOG, 'utf8').trim().split('\n').slice(-6)) console.log('  ' + l);
}
function install() {
  if (HERE === INSTALLED) throw new Error('run install from the project folder, not from the installed copy');
  fs.mkdirSync(INSTALLED, { recursive: true }); fs.mkdirSync(path.dirname(PLIST), { recursive: true });
  for (const f of FILES) fs.copyFileSync(path.join(HERE, f), path.join(INSTALLED, f));
  const x = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  fs.writeFileSync(PLIST, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key><array><string>${x(process.execPath)}</string><string>${x(path.join(INSTALLED, 'lab-mirror.mjs'))}</string><string>run</string></array>
  <key>StartCalendarInterval</key><dict><key>Hour</key><integer>17</integer><key>Minute</key><integer>15</integer></dict>
  <key>RunAtLoad</key><true/>
  <key>ProcessType</key><string>Background</string>
  <key>StandardOutPath</key><string>${x(path.join(INSTALLED, 'launchd.log'))}</string>
  <key>StandardErrorPath</key><string>${x(path.join(INSTALLED, 'launchd.log'))}</string>
</dict></plist>
`);
  const dom = `gui/${process.getuid()}`;
  spawnSync('/bin/launchctl', ['bootout', `${dom}/${LABEL}`]);   // replace an older copy of the job, if there is one
  const r = spawnSync('/bin/launchctl', ['bootstrap', dom, PLIST], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error('launchctl could not start the job: ' + (r.stderr || '').trim());
}

const cmd = process.argv[2] || 'sync';
try {
  if (cmd === 'run') await run();
  else if (cmd === 'status') status();
  else if (cmd === 'remove') { spawnSync('/bin/launchctl', ['bootout', `gui/${process.getuid()}/${LABEL}`]); fs.rmSync(PLIST, { force: true }); console.log('schedule removed. The folder is untouched.'); }
  else if (cmd === 'sync' || cmd === 'install') {
    const r = await sync(); console.log(`${ROOT}\n  ${say(r)}`); r.warnings.forEach(w => console.log('  NOTE: ' + w));
    if (cmd === 'install') { install(); status(); } else refreshInstalled();
  } else { console.error('Usage: node scripts/lab-mirror.mjs [sync | install | status | remove | run]'); process.exitCode = 1; }
} catch (e) { console.error('Failed: ' + scrub(e.message).slice(0, 300)); process.exitCode = 1; }

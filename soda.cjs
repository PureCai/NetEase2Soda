#!/usr/bin/env node
/**
 * qishui-playlist-repair: SodaMusic client API (search / playlists / detail / write-back / lyrics).
 *
 * Reproduces the desktop client's signed requests with
 * <appDir>\resources\app.asar.unpacked\bdms.node (X-Helios/X-Medusa), TT common params,
 * and (only for me/* endpoints) cookies exported by `setup.ps1 -Action cookies`.
 *
 * usage: node soda.cjs --config <config.json> --work <dir> <command> [args]
 *   search   --targets <work/diff/search-targets.json> --out <work/search/results.jsonl> [--concurrency 4] [--limit N]
 *   playlists
 *   detail   <playlist_id>
 *   appendmedia    <playlist_id> <id,id,...>
 *   deletemedia    <playlist_id> <id,id,...>
 *   deleteplaylist <playlist_id>
 *   applyplan      <playlist_id> [plan.json]        (default work/apply-plan.json)
 *   lyrics                                          (work/lyric-entries.json -> work/lyric-compare.jsonl)
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');

const APP_ID = '386088';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const expand = (p) => (p || '').replace(/%([^%]+)%/g, (_, k) => process.env[k] ?? `%${k}%`);

function arg(name, def = '') {
  const i = process.argv.indexOf('--' + name);
  return i === -1 ? def : process.argv[i + 1];
}
function positionals() {
  const out = [];
  for (let i = 2; i < process.argv.length; i++) {
    const a = process.argv[i];
    if (a.startsWith('--')) { i++; continue; }
    out.push(a);
  }
  return out;
}

function loadContext() {
  const configPath = arg('config', path.join(__dirname, 'config.json'));
  const work = path.resolve(arg('work', path.join(__dirname, 'work')));
  const cfg = JSON.parse(fs.readFileSync(configPath, 'utf8').replace(/^\uFEFF/, ''));
  const appDir = expand(cfg.soda.appDir || '');
  if (!appDir) throw new Error('config.soda.appDir is empty: run setup.ps1 -Action find -WriteConfig');
  const bdmsPath = path.join(appDir, 'resources', 'app.asar.unpacked', 'bdms.node');
  if (!fs.existsSync(bdmsPath)) throw new Error(`bdms.node not found: ${bdmsPath}`);
  const bdms = require(bdmsPath);
  const dataDir = expand(cfg.soda.dataDir || '%APPDATA%\\SodaMusic');
  const deviceFile = path.join(dataDir, 'DeviceV1');
  const dev = JSON.parse(zlib.gunzipSync(fs.readFileSync(deviceFile)).toString().replace(/\u0000+$/, ''));
  bdms.init({ deviceId: dev.did });
  return { cfg, work, appDir, dataDir, bdms, dev };
}

function cookieHeader(ctx) {
  const dir = path.join(ctx.work, 'cookies');
  const dbPath = path.join(dir, 'Cookies.db');
  const keyPath = path.join(dir, 'aes-key.hex');
  if (!fs.existsSync(dbPath) || !fs.existsSync(keyPath)) {
    throw new Error('cookies missing: run `setup.ps1 -Action cookies` first (needed for me/* endpoints)');
  }
  const key = Buffer.from(fs.readFileSync(keyPath, 'utf8').trim(), 'hex');
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(dbPath, { readOnly: true });
  const rows = db.prepare('SELECT host_key, name, value, encrypted_value FROM cookies').all();
  db.close();
  const out = [];
  for (const row of rows) {
    let value = row.value || '';
    if (!value && row.encrypted_value && row.encrypted_value.length) {
      try {
        const buf = Buffer.from(row.encrypted_value);
        const prefix = buf.subarray(0, 3).toString();
        if (prefix === 'v10' || prefix === 'v11') {
          const nonce = buf.subarray(3, 15);
          const rest = buf.subarray(15);
          const tag = rest.subarray(rest.length - 16);
          const data = rest.subarray(0, rest.length - 16);
          const dec = crypto.createDecipheriv('aes-256-gcm', key, nonce);
          dec.setAuthTag(tag);
          value = Buffer.concat([dec.update(data), dec.final()]).toString('utf8');
        }
      } catch { value = ''; }
    }
    if (value && row.host_key.includes('qishui.com')) out.push(`${row.name}=${value}`);
  }
  if (!out.length) throw new Error('no qishui cookies decrypted; log in again and re-run setup.ps1 -Action cookies');
  return out.join('; ');
}

function makeClient(ctx) {
  const { cfg, dev } = ctx;
  const common = {
    aid: APP_ID, app_name: 'luna_pc', region: 'cn', geo_region: 'cn', os_region: 'cn', sim_region: '',
    device_id: dev.did, cdid: '', iid: dev.iid || '', version_name: cfg.soda.versionName || '3.9.0',
    version_code: String(cfg.soda.versionCode || '30090000'), channel: 'official', build_mode: '',
    network_carrier: '', ac: 'wifi', tz_name: 'Asia/Shanghai', resolution: '',
    device_platform: 'windows', device_type: 'Windows', os_version: os.version(), fp: dev.did,
  };
  const ua = (cfg.search && cfg.search.userAgent) || 'LunaPC/3.9.0(20260101)';
  let cookie = null;
  function cookies() { if (cookie === null) cookie = cookieHeader(ctx); return cookie; }

  function sign(url, headers) {
    const lines = Object.entries(headers).map(([k, v]) => `${k}\r\n${v}`).join('\r\n');
    const raw = ctx.bdms.generateHttpSignatureHeaders(url, lines);
    const parts = raw.split('\r\n').filter((t) => t.trim());
    const out = { ...headers };
    for (let i = 0; i < parts.length; i += 2) out[parts[i]] = parts[i + 1];
    return out;
  }

  async function call(method, pathName, query = {}, body, opts = {}) {
    const url = new URL((cfg.search && cfg.search.apiBase) || 'https://api.qishui.com');
    const base = url.toString().replace(/\/$/, '');
    const u = new URL(base + pathName);
    for (const [k, v] of Object.entries(common)) u.searchParams.set(k, String(v));
    for (const [k, v] of Object.entries(query || {})) {
      if (v === undefined || v === null || v === '') continue;
      u.searchParams.set(k, String(v));
    }
    const headers = {
      'user-agent': ua, accept: 'application/json',
      'x-luna-background-type': 'foreground', 'x-luna-is-background-req': '0', 'x-luna-is-local-user': '1',
    };
    if (opts.useCookies) headers.cookie = cookies();
    let payload;
    if (method !== 'GET' && body !== undefined) {
      payload = JSON.stringify(body);
      headers['content-type'] = 'application/json; charset=utf-8';
    }
    const signed = sign(u.toString(), headers);
    const res = await fetch(u, { method, headers: signed, body: payload });
    const text = await res.text();
    let json;
    try { json = JSON.parse(text); } catch { json = { raw: text.slice(0, 400) }; }
    return { status: res.status, json };
  }
  return { call };
}

// ---------- search ----------
function nz(s) {
  return (s || '').toLowerCase().replace(/[\s\u3000，。！？、；：""''（）()\[\]【】「」《》<>·\-—_,.!?;:'"/\\|@#$%^&*+=~`]/g, '');
}
function baseTitle(s) {
  let t = (s || '').replace(/[（(\[【][^）)\]】]*[）)\]】]/g, '');
  t = t.split(/\s*[-–—]\s*/)[0];
  return nz(t);
}
function firstArtist(s) {
  return (((s || '').split(/[,/、&，]| feat\. | ft\. /i).map((x) => x.trim()).filter(Boolean)[0]) || '');
}
function titleHit(cands, target) {
  const nt = nz(target.name);
  const bt = baseTitle(target.name);
  return cands.find((c) => {
    const nc = nz(c.name);
    const bc = baseTitle(c.name);
    return nc === nt || bc === bt || (nt && (nc.includes(nt) || nt.includes(nc)) && Math.abs(nc.length - nt.length) <= 4);
  });
}

async function cmdSearch(client, ctx) {
  const targetsFile = arg('targets');
  const out = arg('out', path.join(ctx.work, 'search', 'results.jsonl'));
  if (!targetsFile) throw new Error('usage: search --targets <file> --out <file> [--concurrency N] [--limit N]');
  const cfg = ctx.cfg.search || {};
  const concurrency = Number(arg('concurrency', cfg.concurrency || 4));
  const delayMs = Number(arg('delay', cfg.delayMs || 120));
  const maxAttempts = Number(cfg.maxAttempts || 2);

  async function searchOnce(q) {
    const query = {
      q, search_type: 'track', cursor: '', search_id: '', search_method: 'input',
      from_search_id: '', search_scene: '', scene_name: 'search', debug_params: '',
    };
    const r = await client.call('GET', '/luna/pc/search/track', query);
    if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
    if (r.json.status_code) throw new Error(`biz ${r.json.status_code}`);
    const tracks = [];
    for (const g of r.json.result_groups || []) {
      for (const item of g.data || []) {
        const tr = item.entity && item.entity.track;
        if (!tr) continue;
        tracks.push({
          id: tr.id, name: tr.name,
          artists: (tr.artists || []).map((a) => a.name || ''),
          album: (tr.album && tr.album.name) || '',
          dur: Math.round((tr.duration || 0) / 1000),
          bitrates: (tr.bit_rates || []).length,
          limited_free: tr.limited_free_info || null,
          preview: tr.preview || null,
        });
      }
    }
    return tracks;
  }

  const targets = JSON.parse(fs.readFileSync(targetsFile, 'utf8'));
  const limit = arg('limit') ? Math.min(Number(arg('limit')), targets.length) : targets.length;
  const todo = targets.slice(0, limit);
  const results = new Array(todo.length);
  let next = 0, done = 0;
  const started = Date.now();
  async function processOne(t) {
    const q1 = `${t.name} ${firstArtist(t.artists)}`.trim();
    let cands = [], error = null;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try { cands = await searchOnce(q1); error = null; break; }
      catch (e) { error = String(e && e.message || e).slice(0, 300); await sleep(800); }
    }
    const queries = [q1];
    if (!titleHit(cands, t) && !error) {
      try {
        const more = await searchOnce(t.name);
        queries.push(t.name);
        const seen = new Set(cands.map((c) => c.id));
        for (const c of more) if (!seen.has(c.id)) cands.push(c);
      } catch (e) { error = String(e && e.message || e).slice(0, 300); }
    }
    return { ...t, queries, error, candidates: cands.slice(0, 24), title_hit: !!titleHit(cands, t) };
  }
  async function worker() {
    while (true) {
      const i = next++;
      if (i >= todo.length) return;
      try { results[i] = await processOne(todo[i]); }
      catch (e) { results[i] = { ...todo[i], error: String(e && e.message || e).slice(0, 300), candidates: [] }; }
      done++;
      if (done % 20 === 0) console.log(`progress ${done}/${todo.length}`);
      await sleep(delayMs);
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, concurrency) }, worker));
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  fs.writeFileSync(out, results.map((r) => JSON.stringify(r)).join('\n') + '\n');
  const hits = results.filter((r) => r && r.title_hit).length;
  const errors = results.filter((r) => r && r.error).length;
  console.log(`DONE ${results.length} targets, title-hit=${hits}, errors=${errors} -> ${out}`);
}

// ---------- playlist read ----------
async function cmdPlaylists(client, ctx) {
  const r = await client.call('GET', '/luna/pc/me/playlist', {}, undefined, { useCookies: true });
  fs.writeFileSync(path.join(ctx.work, 'playlists.json'), JSON.stringify(r.json, null, 1));
  const list = (r.json.playlists || []).map((p) => ({
    id: p.id, title: p.title, count_tracks: p.count_tracks,
    track_cnt: p.resource_cnt && p.resource_cnt.track_cnt,
  }));
  console.log(JSON.stringify(list, null, 1));
}

async function cmdDetail(client, ctx, pid) {
  const all = [];
  let cursor = '', sess = '';
  for (let i = 0; i < 30; i++) {
    const r = await client.call('GET', '/luna/pc/playlist/detail', {
      playlist_id: pid, cursor, count: 50, session_id: sess, reverse: false, ab_param: '',
    }, undefined, { useCookies: true });
    if (r.json.status_code) { console.error('detail error', r.status, JSON.stringify(r.json).slice(0, 300)); break; }
    for (const mr of r.json.media_resources || []) {
      const tw = (mr.entity && mr.entity.track_wrapper) || {};
      const t = tw.track || (mr.entity && mr.entity.track) || {};
      all.push({
        id: t.id, name: t.name, artists: (t.artists || []).map((a) => a.name),
        album: t.album && t.album.name, dur: Math.round((t.duration || 0) / 1000),
      });
    }
    if (!r.json.has_more) break;
    cursor = r.json.next_cursor || '';
    sess = r.json.session_id || sess;
  }
  const out = path.join(ctx.work, `detail-${pid}.json`);
  fs.writeFileSync(out, JSON.stringify(all, null, 1));
  console.log(`tracks=${all.length} -> ${out}`);
}

// ---------- playlist write ----------
async function cmdAppendDelete(client, ctx, cmd, pid, idsArg) {
  const ids = (idsArg || '').split(',').filter(Boolean);
  const p = cmd === 'appendmedia' ? '/luna/pc/me/playlist/media/append' : '/luna/pc/me/playlist/media/delete';
  const r = await client.call('POST', p, {}, { playlist_id: pid, media: ids.map((id) => ({ id, type: 'track' })) }, { useCookies: true });
  console.log(cmd, '->', r.status, 'biz', r.json.status_code ?? 0, JSON.stringify(r.json.status_info || {}).slice(0, 200));
  if (r.json.status_code) process.exit(1);
}

async function cmdDeletePlaylist(client, ctx, pid) {
  const r = await client.call('POST', '/luna/pc/me/playlist/delete', {}, { playlist_ids: [pid] }, { useCookies: true });
  console.log('deleteplaylist ->', r.status, JSON.stringify(r.json.status_info || {}).slice(0, 200));
}

async function cmdApplyPlan(client, ctx, pid, planFile) {
  const plan = JSON.parse(fs.readFileSync(path.join(ctx.work, planFile || 'apply-plan.json'), 'utf8'));
  const chunk = (arr, n) => arr.reduce((a, x, i) => (i % n ? a[a.length - 1].push(x) : a.push([x]), a), []);
  const result = { playlistId: pid, append: [], delete: [] };
  for (const batch of chunk((plan.appends || []).map((x) => x.id), 20)) {
    let r = await client.call('POST', '/luna/pc/me/playlist/media/append', {}, { playlist_id: pid, media: batch.map((id) => ({ id, type: 'track' })) }, { useCookies: true });
    if (r.json.status_code) { await sleep(700); r = await client.call('POST', '/luna/pc/me/playlist/media/append', {}, { playlist_id: pid, media: batch.map((id) => ({ id, type: 'track' })) }, { useCookies: true }); }
    result.append.push({ ids: batch, biz: r.json.status_code ?? 0 });
    console.log('append', batch.length, '-> biz', r.json.status_code ?? 0);
    await sleep(300);
  }
  for (const batch of chunk(plan.deletes || [], 30)) {
    let r = await client.call('POST', '/luna/pc/me/playlist/media/delete', {}, { playlist_id: pid, media: batch.map((id) => ({ id, type: 'track' })) }, { useCookies: true });
    if (r.json.status_code) { await sleep(700); r = await client.call('POST', '/luna/pc/me/playlist/media/delete', {}, { playlist_id: pid, media: batch.map((id) => ({ id, type: 'track' })) }, { useCookies: true }); }
    result.delete.push({ ids: batch, biz: r.json.status_code ?? 0 });
    console.log('delete', batch.length, '-> biz', r.json.status_code ?? 0);
    await sleep(300);
  }
  fs.writeFileSync(path.join(ctx.work, 'apply-result.json'), JSON.stringify(result, null, 1));
  console.log('DONE ->', path.join(ctx.work, 'apply-result.json'));
}

// ---------- lyrics ----------
function cleanNetease(d) {
  return ((d && d.lrc && d.lrc.lyric) || '')
    .replace(/\[\d{2}:\d{2}(?:[.:]\d{2,3})?\]/g, '\n')
    .replace(/^[^:\n]{1,8}\s*:\s*.*$/gm, '')
    .replace(/[（(].*?[)）]/g, '');
}
function cleanSoda(d) {
  return ((d && d.lyric && d.lyric.content) || '')
    .replace(/\[\d+,\d+\]/g, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/\[[^\]]*\]/g, '\n');
}
function normalizeLyric(s) {
  return (s || '').toLowerCase().replace(/[\s\u3000]+/g, '').replace(/[^0-9a-z\u4e00-\u9fff\uac00-\ud7af\u3040-\u30ff]/g, '');
}
function bigrams(s) {
  const m = new Map();
  for (let i = 0; i < s.length - 1; i++) m.set(s.slice(i, i + 2), (m.get(s.slice(i, i + 2)) || 0) + 1);
  return m;
}
function dice(a, b) {
  if (!a || !b || a.length < 20 || b.length < 20) return 0;
  const A = bigrams(a), B = bigrams(b);
  let inter = 0, total = 0;
  for (const [g, n] of A) { total += n; if (B.has(g)) inter += Math.min(n, B.get(g)); }
  for (const [, n] of B) total += n;
  return (2 * inter) / total;
}
async function neteaseLyric(id) {
  const res = await fetch(`https://music.163.com/api/song/lyric?os=pc&id=${id}&lv=-1&kv=-1&tv=-1`, {
    headers: { 'user-agent': 'Mozilla/5.0', referer: 'https://music.163.com/' },
  });
  try { return JSON.parse(await res.text()); } catch { return null; }
}
async function cmdLyrics(client, ctx) {
  const entries = JSON.parse(fs.readFileSync(path.join(ctx.work, 'lyric-entries.json'), 'utf8'));
  const results = [];
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    let ne = null, cur = null, cand = null;
    try { ne = await neteaseLyric(e.ne_id); } catch {}
    try {
      if (e.cur_id) {
        const r = await client.call('GET', '/luna/pc/track_v2', { track_id: e.cur_id, media_type: 'track', queue_type: 'play', scene: '', enable_refresh_api: 'false', need_show_diversion_anchor: '' });
        cur = r.json;
      }
    } catch {}
    try {
      if (e.cand_id) {
        const r = await client.call('GET', '/luna/pc/track_v2', { track_id: e.cand_id, media_type: 'track', queue_type: 'play', scene: '', enable_refresh_api: 'false', need_show_diversion_anchor: '' });
        cand = r.json;
      }
    } catch {}
    const neText = normalizeLyric(cleanNetease(ne));
    const curText = normalizeLyric(cleanSoda(cur));
    const candText = normalizeLyric(cleanSoda(cand));
    results.push({
      ne_idx: e.ne_idx, row: e.row, name: e.name, conclusion: e.conclusion,
      ne_len: neText.length, cur_len: curText.length, cand_len: candText.length,
      sim_cur: Number(dice(neText, curText).toFixed(3)),
      sim_cand: Number(dice(neText, candText).toFixed(3)),
    });
    if ((i + 1) % 10 === 0) console.log('progress', i + 1, '/', entries.length);
    await sleep(120);
  }
  const out = path.join(ctx.work, 'lyric-compare.jsonl');
  fs.writeFileSync(out, results.map((r) => JSON.stringify(r)).join('\n') + '\n');
  console.log('DONE', results.length, '->', out);
}

(async () => {
  const ctx = loadContext();
  const client = makeClient(ctx);
  const cmd = positionals()[0];
  if (cmd === 'search') return cmdSearch(client, ctx);
  if (cmd === 'playlists') return cmdPlaylists(client, ctx);
  if (cmd === 'detail') return cmdDetail(client, ctx, positionals()[1]);
  if (cmd === 'appendmedia' || cmd === 'deletemedia') return cmdAppendDelete(client, ctx, cmd, positionals()[1], positionals()[2]);
  if (cmd === 'deleteplaylist') return cmdDeletePlaylist(client, ctx, positionals()[1]);
  if (cmd === 'applyplan') return cmdApplyPlan(client, ctx, positionals()[1], positionals()[2]);
  if (cmd === 'lyrics') return cmdLyrics(client, ctx);
  console.log('commands: search | playlists | detail | appendmedia | deletemedia | deleteplaylist | applyplan | lyrics');
})().catch((e) => { console.error('FATAL', (e && e.stack) || e); process.exit(1); });

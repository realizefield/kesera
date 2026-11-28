// ケセラ「みんなの思い出」置き場（Cloudflare Workers + D1 用）
// 役目：思い出の投稿を預かり、一覧を返す。通報が重なったら自動で隠す。
// 必要な設定：D1 データベースを「DB」という名前でつなぐ。任意：KV を「RATE」でつなぐ（連続投稿の制限）。
//             管理用の合言葉は、シークレット「ADMIN_KEY」に入れる（HTMLには書かない）。

const ALLOWED_ORIGIN = 'https://realizefield.github.io';
const REPORT_HIDE_AT = 3;     // 通報がこの数に達したら、自動で隠す
const POST_PER_DAY = 5;       // 1つの回線あたり、1日の投稿数
const LIST_MAX = 50;

const CRISIS = /死にたい|消えたい|自殺|生きていたくない|殺して|もう終わりにしたい/;
const CRISIS_MSG = 'つらいお気持ちを書いてくださって、ありがとうございます。この場所には載せず、ひとりで抱えないでください。よりそいホットライン 0120-279-338（24時間・無料）。いま危険を感じるときは、119か110に電話してください。';

function cors(origin) {
  const ok = origin === ALLOWED_ORIGIN || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin || '');
  return {
    'Access-Control-Allow-Origin': ok ? origin : ALLOWED_ORIGIN,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin',
  };
}
function out(origin, status, body) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...cors(origin) } });
}
async function sha(s) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
}
// 個人情報のにおい（電話番号・メール・アドレス）は、載せない
function personal(t) {
  if (/https?:\/\/|www\./i.test(t)) return 'リンク（アドレス）は載せられません。';
  if (/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(t)) return 'メールアドレスは載せられません。';
  if (/0\d{1,4}[-ー−\s]?\d{1,4}[-ー−\s]?\d{3,4}/.test(t.replace(/[０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 65248)))) return '電話番号は載せられません。';
  return '';
}
async function rateOk(env, key, limit, ttl) {
  if (!env.RATE) return true;
  const n = Number(await env.RATE.get(key)) || 0;
  if (n >= limit) return false;
  await env.RATE.put(key, String(n + 1), { expirationTtl: ttl });
  return true;
}
const clean = (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, n);

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(origin) });
    if (!env.DB) return out(origin, 500, { error: 'no_db' });
    if (origin && origin !== ALLOWED_ORIGIN && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return out(origin, 403, { error: 'origin' });
    const url = new URL(request.url);
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';

    // 一覧
    if (request.method === 'GET' && url.pathname === '/list') {
      const r = await env.DB.prepare('SELECT id,nick,title,body,created,likes FROM posts WHERE hidden=0 ORDER BY id DESC LIMIT ?').bind(LIST_MAX).all();
      return out(origin, 200, { posts: r.results || [] });
    }
    if (request.method !== 'POST') return out(origin, 405, { error: 'method' });

    let b;
    try { const raw = await request.text(); if (raw.length > 8000) return out(origin, 413, { error: 'too_large' }); b = JSON.parse(raw); }
    catch (e) { return out(origin, 400, { error: 'bad_json' }); }

    // 投稿
    if (url.pathname === '/post') {
      const nick = clean(b.nick, 20) || 'ひみつさん';
      const title = clean(b.title, 40) || '（題名なし）';
      const body = clean(b.body, 1500);
      const token = clean(b.token, 80);
      if (body.length < 5) return out(origin, 400, { error: 'short', message: '思い出を、もう少し書いてみてください。' });
      if (token.length < 16) return out(origin, 400, { error: 'token' });
      if (CRISIS.test(nick + title + body)) return out(origin, 200, { held: true, message: CRISIS_MSG });
      const p = personal(nick + ' ' + title + ' ' + body);
      if (p) return out(origin, 400, { error: 'personal', message: p + 'お名前（本名）や、ご住所・お電話も、書かないでくださいね。' });
      if (!(await rateOk(env, 'post:' + ip + ':' + new Date().toISOString().slice(0, 10), POST_PER_DAY, 172800))) return out(origin, 429, { error: 'rate', message: '今日は、投稿の数がいっぱいになりました。また明日、お待ちしています。' });
      const r = await env.DB.prepare('INSERT INTO posts (nick,title,body,created,tokhash) VALUES (?,?,?,?,?)').bind(nick, title, body, Date.now(), await sha(token)).run();
      return out(origin, 200, { ok: true, id: r.meta && r.meta.last_row_id });
    }
    // 「わかる」
    if (url.pathname === '/like') {
      const id = Number(b.id) | 0;
      if (!(await rateOk(env, 'like:' + ip + ':' + id, 1, 604800))) return out(origin, 200, { ok: true, already: true });
      await env.DB.prepare('UPDATE posts SET likes=likes+1 WHERE id=? AND hidden=0').bind(id).run();
      return out(origin, 200, { ok: true });
    }
    // 通報（同じ回線からは、同じ投稿に1回だけ）
    if (url.pathname === '/report') {
      const id = Number(b.id) | 0;
      if (!(await rateOk(env, 'rep:' + ip + ':' + id, 1, 2592000))) return out(origin, 200, { ok: true, already: true });
      await env.DB.prepare('UPDATE posts SET reports=reports+1, hidden=CASE WHEN reports+1>=? THEN 1 ELSE hidden END WHERE id=?').bind(REPORT_HIDE_AT, id).run();
      return out(origin, 200, { ok: true });
    }
    // 投稿者ご本人が消す
    if (url.pathname === '/delete') {
      const id = Number(b.id) | 0;
      const r = await env.DB.prepare('DELETE FROM posts WHERE id=? AND tokhash=?').bind(id, await sha(clean(b.token, 80))).run();
      return out(origin, 200, { ok: !!(r.meta && r.meta.changes) });
    }
    // 管理（野田さん用）：隠れた投稿の一覧／隠す／戻す／消す
    if (url.pathname === '/admin') {
      if (!env.ADMIN_KEY || b.key !== env.ADMIN_KEY) return out(origin, 403, { error: 'key' });
      const id = Number(b.id) | 0;
      if (b.action === 'list') {
        const r = await env.DB.prepare('SELECT id,nick,title,body,created,likes,reports,hidden FROM posts ORDER BY id DESC LIMIT 100').all();
        return out(origin, 200, { posts: r.results || [] });
      }
      if (b.action === 'hide') await env.DB.prepare('UPDATE posts SET hidden=1 WHERE id=?').bind(id).run();
      else if (b.action === 'show') await env.DB.prepare('UPDATE posts SET hidden=0, reports=0 WHERE id=?').bind(id).run();
      else if (b.action === 'delete') await env.DB.prepare('DELETE FROM posts WHERE id=?').bind(id).run();
      else return out(origin, 400, { error: 'action' });
      return out(origin, 200, { ok: true });
    }
    return out(origin, 404, { error: 'not_found' });
  },
};

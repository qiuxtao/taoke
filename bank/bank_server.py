#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""桃课私有轻量云题库服务：零第三方依赖（Python 标准库 + SQLite WAL）。

提供内容级答案存储（按题干归一化匹配，返回正确选项原文数组，兼容单选/多选/判断/多空填空，免疫选项乱序），
并提供 TOKEN 鉴权与零外链单页浏览面板（/ 或 /ui）。
"""

import datetime
import hmac
import json
import os
import re
import sqlite3
import threading
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

DB = os.environ.get("BANK_DB", "/data/bank.db")
PORT = int(os.environ.get("BANK_PORT", "8799"))
BANK_TOKEN = os.environ.get("BANK_TOKEN", "").strip()
ADMIN_TOKEN = os.environ.get("BANK_ADMIN_TOKEN", "").strip() or BANK_TOKEN

_LOCK = threading.Lock()
_PUNCT = re.compile(r"[\s　 ,.;:!?，。、；：！？（）()\[\]【】{}<>《》\"'`~·…—\-_/\\|=+*&^%$#@]+")


def norm(s):
    """归一化题干与选项文本：去除空白及常见中英文标点后转小写。"""
    return _PUNCT.sub("", (s or "")).lower()


def ans_key(texts):
    """生成答案去重键，保留顺序敏感场景外的一致去重。"""
    return "|".join(sorted(norm(t) for t in texts if norm(t)))


def db():
    """获取启用 WAL 模式的 SQLite 连接。"""
    conn = sqlite3.connect(DB, timeout=10)
    conn.execute("PRAGMA journal_mode=WAL")
    return conn


def init():
    """初始化数据库目录与 answers / add_log 表结构。"""
    db_dir = os.path.dirname(os.path.abspath(DB))
    if db_dir:
        os.makedirs(db_dir, exist_ok=True)
    with db() as c:
        c.execute(
            """CREATE TABLE IF NOT EXISTS answers(
                id INTEGER PRIMARY KEY,
                stem_norm TEXT NOT NULL,
                stem TEXT,
                qtype TEXT,
                ans_texts TEXT NOT NULL,
                ans_key TEXT NOT NULL,
                votes INTEGER DEFAULT 1,
                updated_at TEXT,
                UNIQUE(stem_norm, ans_key))"""
        )
        c.execute("CREATE INDEX IF NOT EXISTS idx_stem_norm ON answers(stem_norm)")
        c.execute(
            """CREATE TABLE IF NOT EXISTS add_log(
                id INTEGER PRIMARY KEY,
                ts TEXT, action TEXT, stem TEXT, qtype TEXT, texts TEXT, votes INTEGER, note TEXT)"""
        )
        c.commit()


def _utc_iso():
    return datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _row_out(r):
    try:
        texts = json.loads(r[0])
    except Exception:
        texts = [r[0]] if r[0] else []
    return {"texts": texts, "qtype": r[1], "stem": r[2], "votes": r[3]}


def _log(action, stem, qtype, texts, votes, note=""):
    try:
        with db() as c:
            c.execute(
                "INSERT INTO add_log(ts,action,stem,qtype,texts,votes,note) VALUES(?,?,?,?,?,?,?)",
                (
                    _utc_iso(),
                    action,
                    (stem or "")[:1000],
                    qtype or "",
                    json.dumps(texts or [], ensure_ascii=False),
                    votes,
                    note,
                ),
            )
            c.commit()
    except Exception:
        pass


def search(q, qtype=None):
    """按题干精确或高相似度子串检索正确答案内容数组。"""
    ns = norm(q)
    if len(ns) < 4:
        return None
    qt = (qtype or "").strip()
    with db() as c:
        rows = c.execute(
            "SELECT ans_texts,qtype,stem,votes,stem_norm FROM answers WHERE stem_norm=? ORDER BY votes DESC, id DESC",
            (ns,),
        ).fetchall()
        if rows and qt:
            typed = [r for r in rows if (r[1] or "").strip() == qt]
            if typed:
                rows = typed
        if not rows and len(ns) >= 8:
            cand = c.execute(
                "SELECT ans_texts,qtype,stem,votes,stem_norm FROM answers WHERE instr(stem_norm,?)>0 OR instr(?,stem_norm)>0",
                (ns, ns),
            ).fetchall()

            def score(r):
                sn = r[4]
                ratio = min(len(sn), len(ns)) / max(len(sn), len(ns)) if max(len(sn), len(ns)) else 0
                same_type = 1 if (qt and (r[1] or "").strip() == qt) else 0
                return (same_type, ratio, r[3])

            def ratio_of(sn):
                return min(len(sn), len(ns)) / max(len(sn), len(ns)) if max(len(sn), len(ns)) else 0

            rows = sorted((r for r in cand if ratio_of(r[4]) >= 0.82), key=score, reverse=True)
    return _row_out(rows[0]) if rows else None


def add_item(stem, qtype, texts):
    """写入或票数+1一条题目记录。"""
    ns = norm(stem)
    clean_texts = [("" + str(t)).strip()[:500] for t in (texts or []) if str(t).strip()]
    if len(ns) < 4 or not clean_texts:
        return None
    key = ans_key(clean_texts)
    if not key:
        return None
    now = _utc_iso()
    with _LOCK, db() as c:
        c.execute(
            """INSERT INTO answers(stem_norm,stem,qtype,ans_texts,ans_key,votes,updated_at)
               VALUES(?,?,?,?,?,1,?)
               ON CONFLICT(stem_norm,ans_key) DO UPDATE SET
                 votes=votes+1,
                 updated_at=excluded.updated_at,
                 stem=excluded.stem,
                 qtype=CASE WHEN excluded.qtype<>'' THEN excluded.qtype ELSE answers.qtype END,
                 ans_texts=excluded.ans_texts""",
            (ns, (stem or "")[:1000], (qtype or "")[:40], json.dumps(clean_texts, ensure_ascii=False), key, now),
        )
        c.commit()
        v = c.execute("SELECT votes FROM answers WHERE stem_norm=? AND ans_key=?", (ns, key)).fetchone()
    votes = v[0] if v else 1
    _log("add", stem, qtype, clean_texts, votes)
    return votes


def add_batch(items):
    """批量写入题目条目，返回成功写入或累加条数。"""
    ok_count = 0
    for it in items or []:
        if not isinstance(it, dict):
            continue
        texts = it.get("texts")
        if texts is None and it.get("answer_texts") is not None:
            texts = it.get("answer_texts")
        v = add_item(it.get("stem", ""), it.get("qtype", ""), texts or [])
        if v is not None:
            ok_count += 1
    return ok_count


def delete_item(stem=None, qtype=None, ans_key_val=None, row_id=None):
    """按主键 ID 或归一化题干删除题目记录。"""
    with _LOCK, db() as c:
        if row_id is not None:
            n = c.execute("DELETE FROM answers WHERE id=?", (row_id,)).rowcount
        else:
            ns = norm(stem or "")
            if len(ns) < 1:
                return 0
            sql, args = "DELETE FROM answers WHERE stem_norm=?", [ns]
            if qtype:
                sql += " AND qtype=?"
                args.append(qtype)
            if ans_key_val:
                sql += " AND ans_key=?"
                args.append(ans_key_val)
            n = c.execute(sql, args).rowcount
        c.commit()
    _log("del", stem or ("#id=" + str(row_id)), qtype, [], n, "deleted=%d" % n)
    return n


def list_items(q="", qtype="", limit=50, offset=0):
    """分页浏览与按关键字搜索题库内容。"""
    limit = max(1, min(int(limit or 50), 200))
    offset = max(0, int(offset or 0))
    where = []
    args = []
    kw = (q or "").strip()
    qt = (qtype or "").strip()
    if qt:
        where.append("qtype=?")
        args.append(qt)
    if kw:
        nkw = norm(kw)
        if nkw:
            where.append("(stem LIKE ? OR ans_texts LIKE ? OR stem_norm LIKE ?)")
            args.extend([f"%{kw}%", f"%{kw}%", f"%{nkw}%"])
        else:
            where.append("(stem LIKE ? OR ans_texts LIKE ?)")
            args.extend([f"%{kw}%", f"%{kw}%"])
    clause = ("WHERE " + " AND ".join(where)) if where else ""
    with db() as c:
        total = c.execute(f"SELECT COUNT(*) FROM answers {clause}", args).fetchone()[0]
        rows = c.execute(
            f"SELECT id,stem,qtype,ans_texts,votes,updated_at FROM answers {clause} ORDER BY id DESC LIMIT ? OFFSET ?",
            args + [limit, offset],
        ).fetchall()
    out = []
    for r in rows:
        try:
            texts = json.loads(r[3])
        except Exception:
            texts = [r[3]] if r[3] else []
        out.append({"id": r[0], "stem": r[1], "qtype": r[2], "texts": texts, "votes": r[4], "updated_at": r[5]})
    return {"total": total, "items": out, "limit": limit, "offset": offset}


def export_all():
    """导出全库题目 JSON 数组，方便备份与迁移。"""
    with db() as c:
        rows = c.execute("SELECT id,stem,qtype,ans_texts,votes,updated_at FROM answers ORDER BY id ASC").fetchall()
    out = []
    for r in rows:
        try:
            texts = json.loads(r[3])
        except Exception:
            texts = [r[3]] if r[3] else []
        out.append({"id": r[0], "stem": r[1], "qtype": r[2], "texts": texts, "votes": r[4], "updated_at": r[5]})
    return out


def recent_log(limit=50):
    limit = max(1, min(int(limit or 50), 200))
    with db() as c:
        rows = c.execute("SELECT ts,action,qtype,votes,note,substr(stem,1,80) FROM add_log ORDER BY id DESC LIMIT ?", (limit,)).fetchall()
    return [{"ts": r[0], "action": r[1], "qtype": r[2], "votes": r[3], "note": r[4], "stem": r[5]} for r in rows]


def stats():
    """统计题库条目数、去重题干数及各题型分布。"""
    with db() as c:
        rows = c.execute("SELECT COUNT(*) FROM answers").fetchone()[0]
        stems = c.execute("SELECT COUNT(DISTINCT stem_norm) FROM answers").fetchone()[0]
        types = c.execute("SELECT COALESCE(NULLIF(qtype,''),'未分类'), COUNT(*) FROM answers GROUP BY 1").fetchall()
    return {"rows": rows, "stems": stems, "byType": {t[0]: t[1] for t in types}}


def _extract_token(headers, qs, body_data=None):
    auth = (headers.get("Authorization") or "").strip()
    if auth.lower().startswith("bearer "):
        return auth[7:].strip()
    xt = (headers.get("X-Bank-Token") or "").strip()
    if xt:
        return xt
    qtok = (qs.get("token", [""])[0] or "").strip()
    if qtok:
        return qtok
    if isinstance(body_data, dict):
        bt = str(body_data.get("token") or "").strip()
        if bt:
            return bt
    return ""


def _token_ok(provided, expected):
    if not expected:
        return True
    if not provided:
        return False
    return hmac.compare_digest(provided.encode("utf-8"), expected.encode("utf-8"))


UI_HTML = """<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>桃课 · 私有云题库</title>
<style>
  :root{--bg:#fbfbfa;--card:#fff;--sub:#f4f3ef;--bd:#e6e5e0;--txt:#37352f;--mut:#787774;--acc:#0f7b6c;--acc-bg:rgba(15,123,108,.1);--err:#b91c1c;--r:10px}
  *{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--txt);font:14px/1.6 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif}
  .wrap{max-width:1020px;margin:28px auto;padding:0 16px}
  .bar{display:flex;flex-wrap:wrap;gap:12px;align-items:center;justify-content:space-between;background:var(--card);border:1px solid var(--bd);border-radius:var(--r);padding:16px 20px;margin-bottom:16px}
  .title{display:flex;align-items:baseline;gap:10px}.title h1{margin:0;font-size:20px;font-weight:700}.stat{font-size:13px;color:var(--mut)}
  .ctrl{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
  input,select,button{font:inherit;border-radius:7px;border:1px solid var(--bd);padding:7px 11px;background:#fff;color:var(--txt)}
  input:focus,select:focus{outline:none;border-color:#2383e2}
  button{cursor:pointer;font-weight:600;background:var(--sub)}button:hover{background:#ebe9e2}
  button.primary{background:var(--txt);color:#fff;border-color:var(--txt)}button.primary:hover{background:#23221f}
  button.danger{color:var(--err);padding:4px 9px;font-size:12px}
  .filters{display:flex;flex-wrap:wrap;gap:10px;margin-bottom:14px}
  .filters input{flex:1;min-width:200px}
  .card{background:var(--card);border:1px solid var(--bd);border-radius:var(--r);overflow:hidden}
  .row{padding:14px 18px;border-bottom:1px solid var(--bd);display:flex;gap:14px;justify-content:space-between;align-items:flex-start}
  .row:last-child{border-bottom:none}.meta{font-size:12px;color:var(--mut);margin-bottom:5px;display:flex;gap:8px;flex-wrap:wrap;align-items:center}
  .tag{background:var(--acc-bg);color:var(--acc);padding:1px 7px;border-radius:99px;font-weight:600;font-size:12px}
  .stem{font-weight:600;margin-bottom:6px;word-break:break-word}
  .ans{display:flex;flex-wrap:wrap;gap:6px}.ans span{background:var(--sub);border:1px solid var(--bd);padding:2px 9px;border-radius:6px;font-size:13px;word-break:break-word}
  .pager{display:flex;justify-content:space-between;align-items:center;margin-top:14px;color:var(--mut);font-size:13px}
  .msg{padding:12px 16px;border-radius:var(--r);margin-bottom:14px;background:var(--sub);border:1px solid var(--bd);display:none}
  .msg.err{background:#fef2f2;border-color:#fecaca;color:var(--err);display:block}
</style>
</head>
<body>
<div class="wrap">
  <div class="bar">
    <div class="title"><h1>桃课 · 私有云题库</h1><span class="stat" id="stat">加载中…</span></div>
    <div class="ctrl">
      <input id="tok" type="password" placeholder="输入 BANK_TOKEN（若开启鉴权）" style="width:220px" />
      <button class="primary" id="saveTok">连接 / 刷新</button>
      <button id="expBtn">导出 JSON</button>
    </div>
  </div>
  <div id="msg" class="msg"></div>
  <div class="filters">
    <input id="kw" placeholder="搜索题干或标准答案关键词…" />
    <select id="qtype">
      <option value="">全部题型</option>
      <option value="单选题">单选题</option>
      <option value="多选题">多选题</option>
      <option value="判断题">判断题</option>
      <option value="填空题">填空题</option>
    </select>
    <button id="searchBtn">搜索</button>
  </div>
  <div class="card" id="list"></div>
  <div class="pager">
    <span id="pageInfo"></span>
    <div class="ctrl"><button id="prevBtn">上一页</button><button id="nextBtn">下一页</button></div>
  </div>
</div>
<script>
(() => {
  const $ = (id) => document.getElementById(id);
  const KEY = 'taoke_bank_ui_token';
  $('tok').value = localStorage.getItem(KEY) || '';
  let offset = 0, limit = 30, total = 0;

  function headers() {
    const t = $('tok').value.trim();
    return t ? { 'X-Bank-Token': t } : {};
  }
  function showErr(txt) {
    const m = $('msg');
    if (!txt) { m.className = 'msg'; m.textContent = ''; return; }
    m.className = 'msg err'; m.textContent = txt;
  }
  function esc(s) {
    return ('' + (s == null ? '' : s)).replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  }
  async function loadAll() {
    showErr('');
    const h = headers();
    const sr = await fetch('./stats', { headers: h });
    if (sr.status === 401 || sr.status === 403) {
      $('stat').textContent = '需要鉴权';
      $('list').innerHTML = '';
      return showErr('Token 校验失败，请在右上角输入正确的 BANK_TOKEN 后点击“连接 / 刷新”。');
    }
    const st = await sr.json();
    const types = Object.entries(st.byType || {}).map(([k, v]) => `${k}:${v}`).join(' · ');
    $('stat').textContent = `共 ${st.stems || 0} 题（${st.rows || 0} 条答案）` + (types ? ` · ${types}` : '');

    const qs = new URLSearchParams({ q: $('kw').value.trim(), type: $('qtype').value, limit, offset });
    const lr = await fetch('./list?' + qs.toString(), { headers: h });
    const data = await lr.json();
    total = data.total || 0;
    const items = data.items || [];
    $('pageInfo').textContent = total ? `显示第 ${offset + 1} - ${Math.min(offset + items.length, total)} 条，共 ${total} 条` : '暂无匹配题目';
    $('prevBtn').disabled = offset <= 0;
    $('nextBtn').disabled = offset + limit >= total;
    $('list').innerHTML = items.length ? items.map((it) => `
      <div class="row">
        <div style="flex:1;min-width:0">
          <div class="meta">
            <span>#${it.id}</span>
            <span class="tag">${esc(it.qtype || '未分类')}</span>
            <span>命中 ${it.votes || 1} 次</span>
            <span>${esc((it.updated_at || '').replace('T',' ').replace('Z',''))}</span>
          </div>
          <div class="stem">${esc(it.stem)}</div>
          <div class="ans">${(it.texts || []).map((t) => `<span>${esc(t)}</span>`).join('')}</div>
        </div>
        <button class="danger" data-del="${it.id}">删除</button>
      </div>`).join('') : '<div class="row" style="color:var(--mut)">暂无记录，刷课答题后将自动同步入库。</div>';
  }

  $('saveTok').onclick = () => { localStorage.setItem(KEY, $('tok').value.trim()); offset = 0; loadAll().catch((e) => showErr(e.message)); };
  $('searchBtn').onclick = () => { offset = 0; loadAll().catch((e) => showErr(e.message)); };
  $('qtype').onchange = () => { offset = 0; loadAll().catch((e) => showErr(e.message)); };
  $('kw').onkeydown = (e) => { if (e.key === 'Enter') { offset = 0; loadAll().catch((err) => showErr(err.message)); } };
  $('prevBtn').onclick = () => { offset = Math.max(0, offset - limit); loadAll().catch((e) => showErr(e.message)); };
  $('nextBtn').onclick = () => { offset += limit; loadAll().catch((e) => showErr(e.message)); };
  $('list').onclick = async (e) => {
    const id = e.target && e.target.getAttribute && e.target.getAttribute('data-del');
    if (!id || !confirm('确认删除 #' + id + ' ？')) return;
    await fetch('./del', { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, headers()), body: JSON.stringify({ id: +id }) });
    loadAll().catch((err) => showErr(err.message));
  };
  $('expBtn').onclick = async () => {
    const r = await fetch('./export', { headers: headers() });
    if (!r.ok) return showErr('导出失败（检查 Token）');
    const blob = new Blob([await r.text()], { type: 'application/json;charset=utf-8' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'taoke-bank-backup.json'; a.click();
  };
  loadAll().catch((e) => showErr(e.message));
})();
</script>
</body>
</html>
"""


class H(BaseHTTPRequestHandler):
    def _send(self, code, obj, ctype="application/json; charset=utf-8"):
        body = obj if isinstance(obj, (bytes, bytearray)) else (
            obj.encode("utf-8") if isinstance(obj, str) else json.dumps(obj, ensure_ascii=False).encode("utf-8")
        )
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET,POST,OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type,Authorization,X-Bank-Token")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self._send(204, b"")

    def log_message(self, *a):
        pass

    def do_GET(self):
        u = urllib.parse.urlparse(self.path)
        path = u.path.rstrip("/") or "/"
        qs = urllib.parse.parse_qs(u.query)
        try:
            if path.endswith("/health"):
                return self._send(200, {"ok": True, "authRequired": bool(BANK_TOKEN)})
            if path == "/" or path.endswith("/ui"):
                return self._send(200, UI_HTML, "text/html; charset=utf-8")

            tok = _extract_token(self.headers, qs)
            if not _token_ok(tok, BANK_TOKEN):
                return self._send(401, {"error": "unauthorized"})

            if path.endswith("/search"):
                r = search(qs.get("q", [""])[0], qs.get("type", [""])[0])
                return self._send(200, r if r else {"texts": None})
            if path.endswith("/stats"):
                return self._send(200, stats())
            if path.endswith("/list"):
                return self._send(
                    200,
                    list_items(
                        qs.get("q", [""])[0],
                        qs.get("type", [""])[0],
                        qs.get("limit", ["50"])[0],
                        qs.get("offset", ["0"])[0],
                    ),
                )
            if path.endswith("/export"):
                return self._send(200, {"count": stats()["rows"], "items": export_all()})
            if path.endswith("/log"):
                if not _token_ok(tok, ADMIN_TOKEN):
                    return self._send(403, {"error": "forbidden"})
                return self._send(200, {"log": recent_log(int(qs.get("limit", ["50"])[0] or 50))})
        except Exception as e:
            return self._send(500, {"error": str(e)[:200]})
        self._send(404, {"error": "not found"})

    def do_POST(self):
        u = urllib.parse.urlparse(self.path)
        path = u.path.rstrip("/") or "/"
        qs = urllib.parse.parse_qs(u.query)
        try:
            n = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(n) if n else b""
            data = json.loads(raw.decode("utf-8")) if raw else {}
            tok = _extract_token(self.headers, qs, data)
            if not _token_ok(tok, BANK_TOKEN):
                return self._send(401, {"error": "unauthorized"})

            if path.endswith("/add"):
                if isinstance(data.get("items"), list):
                    cnt = add_batch(data["items"])
                    return self._send(200, {"ok": True, "added": cnt})
                texts = data.get("texts")
                if texts is None and data.get("answer_texts") is not None:
                    texts = data.get("answer_texts")
                v = add_item(data.get("stem", ""), data.get("qtype", ""), texts or [])
                return self._send(200, {"ok": v is not None, "votes": v})
            if path.endswith("/del"):
                if not _token_ok(tok, ADMIN_TOKEN):
                    return self._send(403, {"error": "forbidden"})
                cnt = delete_item(
                    stem=data.get("stem"),
                    qtype=data.get("qtype"),
                    ans_key_val=data.get("ans_key"),
                    row_id=data.get("id"),
                )
                return self._send(200, {"ok": True, "deleted": cnt})
        except Exception as e:
            return self._send(500, {"error": str(e)[:200]})
        self._send(404, {"error": "not found"})


if __name__ == "__main__":
    init()
    print("taoke-bank on :%d db=%s auth=%s" % (PORT, DB, "on" if BANK_TOKEN else "off"), flush=True)
    ThreadingHTTPServer(("0.0.0.0", PORT), H).serve_forever()

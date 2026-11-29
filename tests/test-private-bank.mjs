import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { spawn } from 'node:child_process';
import net from 'node:net';
import { JSDOM } from 'jsdom';

const SCRIPT_PATH = path.resolve(import.meta.dirname, '..', 'taoke.user.js');
const SERVER_PATH = path.resolve(import.meta.dirname, '..', 'bank', 'bank_server.py');

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function waitForHealth(baseUrl, timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(baseUrl + '/health');
      if (r.ok) return await r.json();
    } catch (e) {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('bank_server startup timeout');
}

function loadTaokeAccount({ store = new Map(), onXhr } = {}) {
  const code = fs.readFileSync(SCRIPT_PATH, 'utf8');
  const dom = new JSDOM('<!DOCTYPE html><html><body><div class="catalog-tree"><div class="tree-node-content">随堂测验</div></div><div id="quiz-root"></div></body></html>', {
    url: 'https://talent.shixizhi.huawei.com/course/study',
    pretendToBeVisual: true,
    runScripts: 'outside-only',
  });

  const { window } = dom;
  const { document } = window;
  Object.defineProperty(window.HTMLElement.prototype, 'innerText', {
    get() { return this.textContent || ''; },
    set(v) { this.textContent = v; },
    configurable: true,
  });
  Object.defineProperty(window.HTMLElement.prototype, 'offsetParent', {
    get() {
      let cur = this;
      while (cur && cur.nodeType === 1) {
        if (cur.style && (cur.style.display === 'none' || cur.style.visibility === 'hidden')) return null;
        if (cur.hasAttribute && cur.hasAttribute('hidden')) return null;
        cur = cur.parentElement;
      }
      return this === document.body || this === document.documentElement ? null : document.body;
    },
    configurable: true,
  });
  window.HTMLElement.prototype.getBoundingClientRect = function () {
    let cur = this;
    while (cur && cur.nodeType === 1) {
      if (cur.style && cur.style.display === 'none') return { width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0 };
      cur = cur.parentElement;
    }
    return { width: 120, height: 32, top: 10, left: 10, right: 130, bottom: 42 };
  };
  if (typeof window.InputEvent === 'undefined') window.InputEvent = window.Event;
  if (typeof window.FocusEvent === 'undefined') window.FocusEvent = window.Event;
  if (typeof window.CompositionEvent === 'undefined') window.CompositionEvent = window.Event;

  const intervals = new Set();
  const timeouts = new Set();
  const origSI = globalThis.setInterval, origCI = globalThis.clearInterval;
  const origST = globalThis.setTimeout, origCT = globalThis.clearTimeout;
  const tSI = (fn, ms, ...a) => { const id = origSI(fn, ms, ...a); intervals.add(id); return id; };
  const tCI = (id) => { intervals.delete(id); return origCI(id); };
  const tST = (fn, ms, ...a) => { const id = origST((...x) => { timeouts.delete(id); fn(...x); }, ms, ...a); timeouts.add(id); return id; };
  const tCT = (id) => { timeouts.delete(id); return origCT(id); };
  window.setInterval = tSI; window.clearInterval = tCI;
  window.setTimeout = tST; window.clearTimeout = tCT;

  const sandbox = {
    window, self: window, top: window, parent: window, unsafeWindow: window,
    document, location: window.location, navigator: window.navigator, history: window.history, console,
    setTimeout: tST, clearTimeout: tCT, setInterval: tSI, clearInterval: tCI,
    Event: window.Event, CustomEvent: window.CustomEvent, MouseEvent: window.MouseEvent,
    PointerEvent: window.MouseEvent, KeyboardEvent: window.KeyboardEvent,
    InputEvent: window.InputEvent, FocusEvent: window.FocusEvent, CompositionEvent: window.CompositionEvent,
    HTMLInputElement: window.HTMLInputElement, HTMLTextAreaElement: window.HTMLTextAreaElement,
    HTMLElement: window.HTMLElement, Node: window.Node, MutationObserver: window.MutationObserver,
    localStorage: window.localStorage, sessionStorage: window.sessionStorage,
    GM_getValue: (k, d) => (store.has(k) ? store.get(k) : d),
    GM_setValue: (k, v) => { store.set(k, v); },
    GM_addStyle: () => {},
    GM_registerMenuCommand: () => {},
    GM_xmlhttpRequest: (opts) => {
      tST(async () => {
        try {
          if (onXhr) {
            const handled = await onXhr(opts);
            if (handled) {
              opts.onload && opts.onload({ status: handled.status ?? 200, responseText: typeof handled.body === 'string' ? handled.body : JSON.stringify(handled.body) });
              return;
            }
          }
          const resp = await fetch(opts.url, {
            method: opts.method || 'GET',
            headers: opts.headers || {},
            body: opts.data || undefined,
          });
          const text = await resp.text();
          opts.onload && opts.onload({ status: resp.status, responseText: text });
        } catch (err) {
          opts.onerror && opts.onerror(err);
        }
      }, 0);
    },
  };

  vm.runInNewContext(code, sandbox, { filename: 'taoke.user.js' });

  return {
    dom, window, document, api: window.__TAOKE, store,
    cleanup: () => {
      try { window.__TAOKE?.stop?.(); } catch (e) {}
      for (const id of intervals) origCI(id);
      for (const id of timeouts) origCT(id);
      dom.window.close();
    },
  };
}

function mountQuizDom(document, { shuffleOpt = false } = {}) {
  const root = document.getElementById('quiz-root');
  const q1Opts = shuffleOpt
    ? [{ letter: 'A', text: 'UDP' }, { letter: 'B', text: 'TCP' }]
    : [{ letter: 'A', text: 'TCP' }, { letter: 'B', text: 'UDP' }];
  let cur = 1;
  const answers = { 1: '', 2: ['', ''] };
  let submitted = null;

  function render() {
    if (cur === 1) {
      root.innerHTML = `
        <div class="test-content">
          <div class="quiz-head"><span class="type-name">单选题</span><span>第1/2题</span><span class="answered-count">已答：${answers[1] ? 1 : 0} / 2</span></div>
          <div class="subject-title">1、面向连接的可靠传输协议是？（单选题）</div>
          <div class="q-body"></div>
          <div class="subject-btns"><div class="subject-btn">下一题</div></div>
        </div>
      `;
      const body = root.querySelector('.q-body');
      q1Opts.forEach((o) => {
        const it = document.createElement('div'); it.className = 'option-list-item';
        const lb = document.createElement('label'); lb.className = 'option-list';
        const inp = document.createElement('input'); inp.type = 'radio'; inp.name = 'q1';
        inp.addEventListener('change', () => { answers[1] = o.text; });
        const ord = document.createElement('span'); ord.className = 'option-order-str'; ord.textContent = o.letter + '.';
        const cnt = document.createElement('span'); cnt.className = 'option-content'; cnt.textContent = o.text;
        lb.append(inp, ord, cnt); it.append(lb); body.append(it);
      });
      root.querySelector('.subject-btn').addEventListener('click', () => { cur = 2; render(); });
    } else {
      root.innerHTML = `
        <div class="test-content">
          <div class="quiz-head"><span class="type-name">填空题</span><span>第2/2题</span><button class="top-submit-btn">交卷</button></div>
          <div class="subject-title">2、MSTP 域内生成树称为___，标识为___。（填空题）</div>
          <div id="fill-blanks-label">
            <div class="gap-item"><input type="text" placeholder="请输入答案" class="kltCourse-input" /></div>
            <div class="gap-item"><input type="text" placeholder="请输入答案" class="kltCourse-input" /></div>
          </div>
        </div>
      `;
      const inps = Array.from(root.querySelectorAll('input.kltCourse-input'));
      inps.forEach((inp, idx) => { inp.addEventListener('blur', () => { answers[2][idx] = inp.value; }); });
      root.querySelector('.top-submit-btn').addEventListener('click', () => {
        const ok = answers[1] === 'TCP' && answers[2][0] === 'MSTI（多生成树实例）' && answers[2][1] === 'Instance ID';
        submitted = { ok, q1: answers[1], q2: [...answers[2]] };
        const s = ok ? 20 : 0;
        root.innerHTML = `<div class="score">12 / 20</div><div class="${ok ? 'greenScore' : 'redScore'}">${s}</div><div>${ok ? '通过' : '未通过'}</div><button class="start-test">再测一次</button>`;
      });
    }
  }
  render();
  return () => submitted;
}

test('私有云题库服务端鉴权/检索/网页查看及跨账号 0-AI 满分联动', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'taoke-bank-test-'));
  const port = await getFreePort();
  const token = 'secret-tok-123';
  const baseUrl = `http://127.0.0.1:${port}`;
  const proc = spawn('python', ['-u', SERVER_PATH], {
    env: {
      ...process.env,
      BANK_PORT: String(port),
      BANK_DB: path.join(tmpDir, 'bank.db'),
      BANK_TOKEN: token,
    },
    stdio: 'ignore',
  });

  try {
    const h = await waitForHealth(baseUrl);
    assert.equal(h.ok, true);
    assert.equal(h.authRequired, true);

    // 1. 验证未带 Token 拒绝访问题库，但 /ui 与 /health 正常可打开
    const rUnauth = await fetch(baseUrl + '/stats');
    assert.equal(rUnauth.status, 401);
    const rUi = await fetch(baseUrl + '/ui');
    assert.equal(rUi.status, 200);
    const uiHtml = await rUi.text();
    assert.ok(uiHtml.includes('桃课 · 私有云题库'), '内置 /ui 网页可直接查看');

    // 2. 验证未配置 bankURL 时绝不请求第三方硬编码域名
    const leakedUrls = [];
    const acc0 = loadTaokeAccount({
      onXhr: (opts) => {
        if (!opts.url.includes('mock.local')) { leakedUrls.push(opts.url); return { status: 200, body: {} }; }
        return { status: 200, body: { choices: [{ message: { content: 'A' } }] } };
      },
    });
    try {
      Object.assign(acc0.api.cfg, { provider: 'custom', keys: { custom: 'k' }, baseURL: 'https://mock.local/v1', model: 'm', quizRetryMax: 0 });
      mountQuizDom(acc0.document);
      await acc0.api.solveQuiz();
      assert.equal(leakedUrls.length, 0, '未配置 bankURL 时禁止请求任何外部默认题库域名');
    } finally {
      acc0.cleanup();
    }

    // 3. 账号 1：配置私有库 URL + Token，面板点击测试连接 & AI 作答满分自动入库
    let acc1AiCalls = 0;
    const acc1 = loadTaokeAccount({
      onXhr: (opts) => {
        if (opts.url.startsWith(baseUrl)) return null; // 真实穿透到本地 Python 私有云题库！
        if (opts.url.includes('/chat/completions')) {
          acc1AiCalls++;
          const req = JSON.parse(opts.data || '{}');
          const prompt = req.messages?.[req.messages.length - 1]?.content || '';
          if (prompt.includes('第1/2题')) return { status: 200, body: { choices: [{ message: { content: 'A' } }] } };
          if (prompt.includes('第2/2题')) return { status: 200, body: { choices: [{ message: { content: 'MSTI（多生成树实例）\nInstance ID' } }] } };
        }
        return { status: 200, body: {} };
      },
    });
    try {
      for (let w = 0; w < 20 && !acc1.document.getElementById('cf-bankurl'); w++) {
        await new Promise((r) => setTimeout(r, 120));
      }
      const baseInp = acc1.document.getElementById('cf-base');
      const keyInp = acc1.document.getElementById('cf-key');
      const modelInp = acc1.document.getElementById('cf-model');
      const urlInp = acc1.document.getElementById('cf-bankurl');
      const tokInp = acc1.document.getElementById('cf-banktoken');
      const testBtn = acc1.document.getElementById('cf-banktest');
      assert.ok(baseInp && keyInp && modelInp && urlInp && tokInp && testBtn, '配置面板已渲染 AI 与私有题库控件');
      baseInp.value = 'https://mock.local/v1';
      keyInp.value = 'k';
      modelInp.value = 'm';
      urlInp.value = baseUrl;
      tokInp.value = token;
      urlInp.dispatchEvent(new acc1.window.Event('change'));
      testBtn.click();
      await new Promise((r) => setTimeout(r, 200));
      assert.ok(acc1.document.getElementById('sxz-cfgmsg').textContent.includes('题库连通'), '设置面板点击测试题库应提示连通');

      acc1.api.cfg.quizRetryMax = 0;
      const getSub1 = mountQuizDom(acc1.document);
      await acc1.api.solveQuiz();
      await new Promise((r) => setTimeout(r, 250)); // 等异步批量入库 POST 落盘
      assert.equal(acc1AiCalls, 2, '账号 1 首刷应调用 2 次 AI');
      assert.equal(getSub1()?.ok, true, '账号 1 应满分');

      // 校验服务端确实存下两道题，且 /list & /export & /del 接口均可正常使用
      const listRes = await (await fetch(baseUrl + '/list?q=MSTP', { headers: { 'X-Bank-Token': token } })).json();
      assert.equal(listRes.total, 1);
      assert.deepEqual(listRes.items[0].texts, ['MSTI（多生成树实例）', 'Instance ID']);
      const statsRes = await (await fetch(baseUrl + '/stats', { headers: { 'X-Bank-Token': token } })).json();
      assert.equal(statsRes.stems, 2);

      // 4. 账号 2（模拟另一台设备/全新空 store，且打乱第 1 题选项顺序，禁用 AI）
      let acc2AiCalls = 0;
      const acc2 = loadTaokeAccount({
        store: new Map(), // 全新空存储
        onXhr: (opts) => {
          if (opts.url.startsWith(baseUrl)) return null; // 只连私有云题库
          if (opts.url.includes('/chat/completions')) acc2AiCalls++;
          return { status: 500, body: {} };
        },
      });
      try {
        Object.assign(acc2.api.cfg, { bankURL: baseUrl, bankToken: token, quizRetryMax: 0 });
        const getSub2 = mountQuizDom(acc2.document, { shuffleOpt: true });
        await acc2.api.solveQuiz();
        assert.equal(acc2AiCalls, 0, '账号 2 换新环境应直接命中私有云题库，零次调用 AI');
        assert.deepEqual(getSub2(), { ok: true, q1: 'TCP', q2: ['MSTI（多生成树实例）', 'Instance ID'] }, '即使第 1 题选项从 A 乱序换到 B，账号 2 仍精准选对且双空满分');
      } finally {
        acc2.cleanup();
      }

      // 5. 账号 3（模拟同浏览器切换账号：共享 acc1 的 store、断掉远程网）验证本地持久化内容库可直接命中
      let acc3AiCalls = 0;
      const acc3 = loadTaokeAccount({
        store: acc1.store,
        onXhr: (opts) => {
          if (opts.url.includes('/chat/completions')) acc3AiCalls++;
          return { status: 500, body: {} };
        },
      });
      try {
        const getSub3 = mountQuizDom(acc3.document, { shuffleOpt: true });
        await acc3.api.solveQuiz();
        assert.equal(acc3AiCalls, 0, '同浏览器切换账号应命中持久化本地内容库，无需 AI 也不用重复联网');
        assert.equal(getSub3()?.ok, true);
      } finally {
        acc3.cleanup();
      }

      // 6. 验证 /export 与 /del 删除条目
      const expRes = await (await fetch(baseUrl + '/export', { headers: { Authorization: `Bearer ${token}` } })).json();
      assert.equal(expRes.count, 2);
      const delRes = await (await fetch(baseUrl + '/del', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Bank-Token': token },
        body: JSON.stringify({ id: expRes.items[0].id }),
      })).json();
      assert.equal(delRes.deleted, 1);
    } finally {
      acc1.cleanup();
    }
  } finally {
    try { proc.kill(); } catch (e) {}
    await new Promise((r) => setTimeout(r, 200));
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) {}
  }
});

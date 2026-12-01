import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import net from 'node:net';
import { spawn, execFileSync } from 'node:child_process';
import { JSDOM } from 'jsdom';

const SCRIPT_PATH = path.resolve(import.meta.dirname, '..', 'taoke.user.js');
const SERVER_PATH = path.resolve(import.meta.dirname, '..', 'bank', 'bank_server.py');
const SCRIPT_CODE = fs.readFileSync(SCRIPT_PATH, 'utf8');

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

function loadTaokeEnv({
  url = 'https://talent.shixizhi.huawei.com/course/study',
  html = '<!DOCTYPE html><html><body><div id="quiz-root"></div></body></html>',
  store = new Map(),
  onXhr,
} = {}) {
  const dom = new JSDOM(html, { url, pretendToBeVisual: true, runScripts: 'outside-only' });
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

  let knownWrites = 0;
  const sandbox = {
    window, self: window, top: window, parent: window, unsafeWindow: window,
    document, location: window.location, navigator: window.navigator, history: window.history, console,
    setTimeout: tST, clearTimeout: tCT, setInterval: tSI, clearInterval: tCI,
    Event: window.Event, CustomEvent: window.CustomEvent, MouseEvent: window.MouseEvent,
    PointerEvent: window.MouseEvent, KeyboardEvent: window.KeyboardEvent,
    InputEvent: window.InputEvent || window.Event,
    FocusEvent: window.FocusEvent || window.Event,
    CompositionEvent: window.CompositionEvent || window.Event,
    HTMLInputElement: window.HTMLInputElement, HTMLTextAreaElement: window.HTMLTextAreaElement,
    HTMLElement: window.HTMLElement, Node: window.Node, MutationObserver: window.MutationObserver,
    localStorage: window.localStorage, sessionStorage: window.sessionStorage,
    GM_getValue: (k, d) => (store.has(k) ? store.get(k) : d),
    GM_setValue: (k, v) => { if (k === 'taoke_known_v1') knownWrites++; store.set(k, v); },
    GM_deleteValue: (k) => { store.delete(k); },
    GM_addStyle: () => {},
    GM_registerMenuCommand: () => {},
    GM_xmlhttpRequest: (opts) => {
      tST(async () => {
        try {
          if (onXhr) {
            const handled = await onXhr(opts);
            if (handled) {
              opts.onload && opts.onload({
                status: handled.status ?? 200,
                responseText: typeof handled.body === 'string' ? handled.body : JSON.stringify(handled.body),
              });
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

  vm.runInNewContext(SCRIPT_CODE, sandbox, { filename: 'taoke.user.js' });

  return {
    dom, window, document, api: window.__TAOKE, store,
    getKnownWrites: () => knownWrites,
    cleanup: () => {
      try { window.__TAOKE?.stop?.(); } catch (e) {}
      for (const id of intervals) origCI(id);
      for (const id of timeouts) origCT(id);
      intervals.clear();
      timeouts.clear();
      try { dom.window.close(); } catch (e) {}
    },
  };
}

function mountChoiceQuiz(document, { type = '单选题', stem, options, onDone }) {
  const root = document.getElementById('quiz-root');
  let selected = [];
  root.innerHTML = `
    <div class="test-content">
      <div class="quiz-head"><span class="type-name">${type}</span><span>第1/1题</span><button class="top-submit-btn">交卷</button></div>
      <div class="subject-title">1、${stem}（${type}）</div>
      <div class="q-body"></div>
    </div>
  `;
  const body = root.querySelector('.q-body');
  options.forEach((opt, idx) => {
    const it = document.createElement('div'); it.className = 'option-list-item';
    const lb = document.createElement('label'); lb.className = 'option-list';
    const inp = document.createElement('input');
    inp.type = /多选/.test(type) ? 'checkbox' : 'radio';
    inp.name = 'q1';
    inp.addEventListener('change', () => {
      if (/多选/.test(type)) {
        if (inp.checked && !selected.includes(opt)) selected.push(opt);
      } else {
        selected = [opt];
      }
    });
    const ord = document.createElement('span'); ord.className = 'option-order-str';
    ord.textContent = String.fromCharCode(65 + idx) + '.';
    const cnt = document.createElement('span'); cnt.className = 'option-content';
    cnt.textContent = opt;
    lb.append(inp, ord, cnt);
    it.append(lb);
    body.append(it);
  });
  root.querySelector('.top-submit-btn').addEventListener('click', () => {
    onDone?.(selected);
    root.innerHTML = `<div class="score">10 / 10</div><div class="greenScore">10</div><div>通过</div><button class="start-test">再测一次</button>`;
  });
}

test('本地题库 knownSet：清洗题号/题型并免疫选项顺序重复落盘，同题干不同选项多候选共存不覆盖', async () => {
  const env = loadTaokeEnv();
  try {
    const { api, document } = env;

    // 1. 同一题干带不同装饰、多选答案顺序打乱后重复写入，只应首次写盘
    const w1 = api.knownSet('<p>12、以下属于传输层协议的是？（多选题）</p>', '多选题', ['TCP', 'UDP']);
    assert.equal(w1, true, '首次写入返回 true');
    const writesAfterFirst = env.getKnownWrites();

    const w2 = api.knownSet('以下属于传输层协议的是？', '多选题', ['UDP', 'TCP']);
    assert.equal(w2, false, '顺序颠倒的同一多选题答案应识别为重复并跳过落盘');
    assert.equal(env.getKnownWrites(), writesAfterFirst, '重复写入不得额外触发 GM_setValue');

    // 2. 同题干、不同选项的两道单选题共存，互不覆盖且精准命中各自答案
    assert.equal(api.knownSet('以下关于网络协议的说法正确的是？', '单选题', ['TCP提供可靠传输']), true);
    assert.equal(api.knownSet('以下关于网络协议的说法正确的是？', '单选题', ['UDP是无连接协议']), true);
    const cands = api.knownGetCandidates('以下关于网络协议的说法正确的是', '单选题');
    assert.equal(cands.length, 2, '同题干不同选项的两道题应作为多候选并存，绝不互相覆盖');

    // 第 1 套选项只有 'TCP提供可靠传输'，应选 B
    let got1 = null;
    mountChoiceQuiz(document, {
      type: '单选题',
      stem: '以下关于网络协议的说法正确的是？',
      options: ['HTTP工作在传输层', 'TCP提供可靠传输', 'IP提供可靠传输'],
      onDone: (s) => { got1 = s; },
    });
    await api.solveQuiz();
    assert.deepEqual(got1, ['TCP提供可靠传输']);

    // 第 2 套选项只有 'UDP是无连接协议'，应跳过第一组候选精确匹配到 A
    let got2 = null;
    mountChoiceQuiz(document, {
      type: '单选题',
      stem: '以下关于网络协议的说法正确的是？',
      options: ['UDP是无连接协议', 'ARP工作在应用层', 'ICMP使用TCP封装'],
      onDone: (s) => { got2 = s; },
    });
    await api.solveQuiz();
    assert.deepEqual(got2, ['UDP是无连接协议']);
  } finally {
    env.cleanup();
  }
});

test('客户端增量同步 bankRemoteAddBatch：批内自去重、已同步零请求、失败不误标可补传', async () => {
  let postCount = 0;
  let lastBatch = null;
  let failNext = true;

  const env = loadTaokeEnv({
    onXhr: (opts) => {
      if (opts.url.endsWith('/add')) {
        postCount++;
        lastBatch = JSON.parse(opts.data || '{}').items || [];
        if (failNext) return { status: 500, body: { ok: false } };
        return { status: 200, body: { ok: true, added: lastBatch.length } };
      }
      return { status: 200, body: {} };
    },
  });

  try {
    const { api } = env;
    api.cfg.bankURL = 'https://bank.mock.local';

    const items = [
      { stem: '1、Tracert基于报文头中的___值跟踪路径。（填空题）', qtype: '填空题', texts: ['TTL'] },
      { stem: 'Tracert基于报文头中的___值跟踪路径。', qtype: '填空题', texts: ['TTL'] }, // 批内重复变形
      { stem: '2、TCP 默认可靠传输。(判断题)', qtype: '判断题', texts: ['正确'] },
    ];

    // 1. 服务端 500 失败：批内应去重成 2 条发出，且失败后不得标为已同步
    const rFail = await api.bankRemoteAddBatch(items);
    assert.equal(rFail.ok, false);
    assert.equal(postCount, 1);
    assert.equal(lastBatch.length, 2, '批内重复题干在发包前即应被自去重成 2 条');

    // 2. 重试补传成功
    failNext = false;
    const rOk = await api.bankRemoteAddBatch(items);
    assert.equal(rOk.ok, true);
    assert.equal(rOk.sent, 2);
    assert.equal(postCount, 2);

    // 3. 再次传入完全相同的题目（含题号/括注变形），客户端直接拦截零网络请求
    const rSkip = await api.bankRemoteAddBatch(items);
    assert.equal(rSkip.skipped, true);
    assert.equal(rSkip.sent, 0);
    assert.equal(postCount, 2, '已同步过的题目绝不应再发重复 POST /add');

    // 4. 混合 1 道已同步题 + 1 道全新题：仅增量发出新题
    const rInc = await api.bankRemoteAddBatch([
      items[0],
      { stem: 'HTTP 默认端口号为___。', qtype: '填空题', texts: ['80'] },
    ]);
    assert.equal(rInc.sent, 1);
    assert.equal(postCount, 3);
    assert.equal(lastBatch.length, 1);
    assert.equal(lastBatch[0].texts[0], '80');
  } finally {
    env.cleanup();
  }
});

test('私有云服务端 bank_server.py：题干清洗对齐防重复、批内去重、填空保序与多候选联动', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'taoke-dedup-srv-'));
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const proc = spawn('python', ['-u', SERVER_PATH], {
    env: { ...process.env, BANK_PORT: String(port), BANK_DB: path.join(tmpDir, 'bank.db'), BANK_TOKEN: '' },
    stdio: 'ignore',
  });

  try {
    await waitForHealth(baseUrl);

    // 1. 单批内部自去重 + 清洗题号/题型括注后合并为同一条
    const addRes1 = await (await fetch(baseUrl + '/add', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        items: [
          { stem: '<p>8、DHCP服务器运行在___端口，客户端运行在___端口。（填空题）</p>', qtype: '填空题', texts: ['67', '68'] },
          { stem: 'DHCP服务器运行在___端口，客户端运行在___端口。', qtype: '填空题', texts: ['67', '68'] },
        ],
      }),
    })).json();
    assert.equal(addRes1.inserted, 1);
    assert.equal(addRes1.deduped, 1);

    // 2. 再次以纯题干入库相同条目：合并 votes=2，行数保持 1
    const addRes2 = await (await fetch(baseUrl + '/add', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        items: [{ stem: 'DHCP服务器运行在___端口，客户端运行在___端口。', qtype: '填空题', texts: ['67', '68'] }],
      }),
    })).json();
    assert.equal(addRes2.inserted, 0);
    assert.equal(addRes2.merged, 1);

    // 3. 多空填空顺序敏感：68|67 与 67|68 应区分，不误判成重复
    const addRes3 = await (await fetch(baseUrl + '/add', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        items: [{ stem: 'DHCP服务器运行在___端口，客户端运行在___端口。', qtype: '填空题', texts: ['68', '67'] }],
      }),
    })).json();
    assert.equal(addRes3.inserted, 1, '顺序不同的多空填空应独立存储');

    // 4. 同题干不同选项的两道单选题共存，/search 返回 candidates 供客户端精准区分
    await fetch(baseUrl + '/add', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        items: [
          { stem: '以下关于路由器的说法正确的是？（单选题）', qtype: '单选题', texts: ['工作在网络层'] },
          { stem: '以下关于路由器的说法正确的是？（单选题）', qtype: '单选题', texts: ['可隔离广播域'] },
        ],
      }),
    });

    const searchJson = await (await fetch(baseUrl + '/search?q=' + encodeURIComponent('以下关于路由器的说法正确的是？') + '&type=' + encodeURIComponent('单选题'))).json();
    assert.equal(searchJson.candidates.length, 2, '服务端 /search 应返回同题干的全部候选答案');

    // 用新客户端（零 AI）测试命中第二组候选答案
    const env = loadTaokeEnv({
      onXhr: (opts) => {
        if (opts.url.startsWith(baseUrl)) return null;
        return { status: 500, body: {} };
      },
    });
    try {
      env.api.cfg.bankURL = baseUrl;
      let picked = null;
      mountChoiceQuiz(env.document, {
        type: '单选题',
        stem: '以下关于路由器的说法正确的是？',
        options: ['工作在物理层', '可隔离广播域', '仅用于单播'],
        onDone: (s) => { picked = s; },
      });
      await env.api.solveQuiz();
      assert.deepEqual(picked, ['可隔离广播域'], '客户端应自动遍历云端 candidates 并精准选出匹配当前选项的答案');
    } finally {
      env.cleanup();
    }
  } finally {
    try { proc.kill(); } catch (e) {}
    await new Promise((r) => setTimeout(r, 200));
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) {}
  }
});

test('结课考试 maybeHarvestExam：拦截错题与半对题、正确映射全题型、按 examResultId 幂等防重', async () => {
  let detailFetchCount = 0;
  let cloudPostCount = 0;
  let cloudItems = [];

  const mockExamDetail = {
    code: 200,
    data: {
      examResultId: '2126239592206303233',
      answerDetailsFlag: 2,
      subjectList: [
        // 判断题：answer="0" -> 错误；answer="1" -> 正确
        {
          subjectId: 'j1', subjectType: 1, subjectScore: 2, userScore: 2, answerRight: 1,
          subjectTitle: '交换机不能对数据帧进行交换。(判断题)',
          answer: '0', subjectOptionVOList: [],
        },
        {
          subjectId: 'j2', subjectType: 1, subjectScore: 2, userScore: 2, answerRight: 1,
          subjectTitle: 'MSTP 中 Discarding 端口不转发流量。（判断题）',
          answer: '1', subjectOptionVOList: [],
        },
        // 单选题全对
        {
          subjectId: 's1', subjectType: 2, subjectScore: 3, userScore: 3, answerRight: 1,
          subjectTitle: '以下哪种网络覆盖同一城市？（单选题）',
          answer: 'opt3',
          subjectOptionVOList: [
            { optionId: 'opt1', optionTitle: '个人区域网' },
            { optionId: 'opt2', optionTitle: '局域网' },
            { optionId: 'opt3', optionTitle: '城域网' },
          ],
        },
        // 多选题全对（& 连接）
        {
          subjectId: 'm1', subjectType: 3, subjectScore: 3, userScore: 3, answerRight: 1,
          subjectTitle: '关于 ICMP 协议，以下说法正确的是？（多选题）',
          answer: 'mo1&mo2',
          subjectOptionVOList: [
            { optionId: 'mo1', optionTitle: '是IP协议的辅助协议' },
            { optionId: 'mo2', optionTitle: '可传递差错和控制信息' },
            { optionId: 'mo3', optionTitle: '与IP毫无关系' },
          ],
        },
        // 填空题全对（fillBlankVOList）
        {
          subjectId: 'g1', subjectType: 6, subjectScore: 1, userScore: 1, answerRight: 1,
          subjectTitle: 'DHCP 基于___工作，服务器在___号端口。（填空题）',
          fillBlankVOList: [{ index: 2, userAnswer: '67' }, { index: 1, userAnswer: 'UDP' }],
        },
        // 错题（answerRight=0）-> 绝不入库
        {
          subjectId: 'w1', subjectType: 2, subjectScore: 3, userScore: 0, answerRight: 0,
          subjectTitle: 'CloudCampus 业务发放快能提升多少？（单选题）',
          answer: 'wo3',
          subjectOptionVOList: [{ optionId: 'wo3', optionTitle: '600%' }],
        },
        // 半对题（answerRight=2, userScore=0.5 < subjectScore=1）-> 绝不入库！
        {
          subjectId: 'p1', subjectType: 6, subjectScore: 1, userScore: 0.5, answerRight: 2,
          subjectTitle: '曼彻斯特编码中位周期中心的___跳变代表0，差分曼彻斯特编码中___跳变代表0。（填空题）',
          fillBlankVOList: [{ index: 1, userAnswer: '向下' }, { index: 2, userAnswer: '有' }],
        },
      ],
    },
  };

  const env = loadTaokeEnv({
    url: 'https://talent.shixizhi.huawei.com/iexam/1365189427395223554/examResult?examId=100&examResultId=2126239592206303233',
    onXhr: (opts) => {
      if (opts.url.includes('/answerDetails/2126239592206303233')) {
        detailFetchCount++;
        return { status: 200, body: mockExamDetail };
      }
      if (opts.url.includes('/answerDetails/contest_hidden')) {
        detailFetchCount++;
        return { status: 200, body: { code: 200, data: { answerDetailsFlag: -1, subjectList: [{ subjectType: 1, subjectScore: 2, userScore: 2, answerRight: 1, subjectTitle: '不应收录', answer: '1' }] } } };
      }
      if (opts.url.endsWith('/add')) {
        cloudPostCount++;
        cloudItems = JSON.parse(opts.data || '{}').items || [];
        return { status: 200, body: { ok: true, added: cloudItems.length } };
      }
      return { status: 200, body: {} };
    },
  });

  try {
    const { api } = env;
    api.cfg.bankURL = 'https://bank.mock.local';

    // 1. 首次采集结课详情
    const r1 = await api.maybeHarvestExam();
    assert.equal(r1.ok, true);
    assert.equal(r1.count, 5, '7题中应仅安全收录 5 道全对题（过滤 1 错题 + 1 半对题）');
    assert.equal(r1.localAdded, 5);
    assert.equal(r1.remoteSent, 5);
    assert.equal(detailFetchCount, 1);
    assert.equal(cloudPostCount, 1);

    assert.deepEqual(Array.from(api.knownGet('交换机不能对数据帧进行交换')), ['错误']);
    assert.deepEqual(Array.from(api.knownGet('MSTP中Discarding端口不转发流量')), ['正确']);
    assert.deepEqual(Array.from(api.knownGet('以下哪种网络覆盖同一城市')), ['城域网']);
    assert.deepEqual(Array.from(api.knownGet('关于ICMP协议以下说法正确的是')), ['是IP协议的辅助协议', '可传递差错和控制信息']);
    assert.deepEqual(Array.from(api.knownGet('DHCP基于___工作服务器在___号端口')), ['UDP', '67']);
    assert.equal(api.knownGet('CloudCampus业务发放快能提升多少'), null, '错题不得入库');
    assert.equal(api.knownGet('曼彻斯特编码中位周期中心的___跳变代表0差分曼彻斯特编码中___跳变代表0'), null, '半对题(0.5/1分)绝对不得入库');

    // 2. 再次打开同一 examResultId 结果页/复盘页，幂等跳过，零额外请求
    const r2 = await api.maybeHarvestExam('2126239592206303233');
    assert.equal(r2.skipped, true);
    assert.equal(detailFetchCount, 1, '同一 examResultId 不得再次请求 answerDetails');
    assert.equal(cloudPostCount, 1, '同一 examResultId 不得重复上传云端');

    // 3. answerDetailsFlag = -1（如比赛隐藏场）跳过不收录
    const rContest = await api.maybeHarvestExam('contest_hidden');
    assert.equal(rContest.skipped, true);
    assert.equal(rContest.count, 0);
    assert.equal(api.knownGet('不应收录'), null);
  } finally {
    env.cleanup();
  }
});

test('readQuestion & cleanQuestionStem：游离DOM块级分隔防已答粘连、清除前导顿号、保留802.11等数字正文', () => {
  const env = loadTaokeEnv();
  try {
    const { document, api } = env;
    const root = document.getElementById('quiz-root');

    // 1. 复现真实随堂测验 DOM：<span>已答：11 / 11</span> 相邻 <p class="subtitle_index">1、</p>
    root.innerHTML = `
      <div class="test-content">
        <div class="return-score"><div class="goto-score">&lt; 返回</div><div class="test-name">随堂测验</div></div>
        <div class="ks-title">
          <span><span class="type-name">判断题</span> 第1/11题</span>
          <div class="submit"><p class="fr"><span style="margin-right:20px;">已答：11 / 11</span></p></div>
        </div>
        <div class="right-main">
          <div class="subtitle">
            <p class="subtitle_index">1、</p>
            <div class="main-title"><div class="content">数据链路层负责将分组报文从源主机发送到目的主机 。(判断题)</div></div>
          </div>
          <div class="option-list-item"><label class="option-list"><span class="option-content">正确</span></label></div>
          <div class="option-list-item"><label class="option-list"><span class="option-content">错误</span></label></div>
        </div>
      </div>`;
    const q1 = api.readQuestion();
    assert.equal(q1.stem, '数据链路层负责将分组报文从源主机发送到目的主机。');

    // 2. 无 .subtitle_index/.ks-title/.main-title 的简化 DOM，仍依靠块级边界分隔避免 11/11 + 1、 粘连且保护 802.11n 正文
    root.innerHTML = `
      <div class="quiz-box">
        <div class="quiz-head"><span class="type-name">单选题</span><span>第1/11题</span><span>已答：11 / 11</span></div>
        <div>1、802.11n 工作在以下哪组频段？（单选题）</div>
        <div class="option-list-item"><label class="option-list"><span class="option-content">2.4GHz 和 5GHz</span></label></div>
        <div class="option-list-item"><label class="option-list"><span class="option-content">仅 5GHz</span></label></div>
      </div>`;
    const q2 = api.readQuestion();
    assert.equal(q2.stem, '802.11n 工作在以下哪组频段？');

    assert.equal(api.cleanQuestionStem('、数据链路层负责将分组报文从源主机发送到目的主机 。( )'), '数据链路层负责将分组报文从源主机发送到目的主机。');
    assert.equal(api.cleanQuestionStem('、以下说法正确的是？（ ）'), '以下说法正确的是？');
    assert.equal(api.cleanQuestionStem('其作用可能是( )'), '其作用可能是（ ）');
    assert.equal(api.cleanQuestionStem('以下对encode()函数作用描述正确的是？（ ）'), '以下对encode()函数作用描述正确的是？');
    assert.equal(api.cleanQuestionStem('关于 encode()'), '关于 encode()');
    assert.equal(api.cleanQuestionStem('、VRP 其中______级用户可使用命令等。（ ）'), 'VRP 其中___级用户可使用命令等。');
    assert.equal(api.cleanQuestionStem('基本ACL的编号范围是___，高级ACL的编号范围是___。（ ）'), '基本ACL的编号范围是___，高级ACL的编号范围是___。');
    assert.equal(api.cleanQuestionStem('1、192.168.1.1 属于哪类地址？'), '192.168.1.1 属于哪类地址？');
    assert.equal(api.cleanQuestionStem('12. 802.1Q 标签占多少字节？'), '802.1Q 标签占多少字节？');
  } finally {
    env.cleanup();
  }
});

test('题型与答案结构校验 + 防老客户端脏题干倒灌覆写', async () => {
  const env = loadTaokeEnv();
  try {
    const { api } = env;
    // 1. 客户端拦截不合规入库：单选题多答案、多选题仅1个答案、判断题非标准值、填空题空位数不匹配
    assert.equal(api.knownSet('单选不可存两项？', '单选题', ['选项A', '选项B']), false);
    assert.equal(api.knownSet('多选不可只存一项？', '多选题', ['仅一项']), false);
    assert.equal(api.knownSet('判断仅限对错？', '判断题', ['不确定']), false);
    assert.equal(api.knownSet('填空题___与___共两空。', '填空题', ['只填一个']), false);
    assert.equal(api.knownSet('TCP 提供可靠传输。', '判断题', ['对']), true);
    assert.deepEqual(Array.from(api.knownGet('TCP 提供可靠传输')), ['正确']);
  } finally {
    env.cleanup();
  }

  // 2. 服务端结构拦截 + 即使收到带「、」和「 。( )」的旧端 merge 请求也绝不污染已清洗 stem
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'taoke-guard-srv-'));
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const proc = spawn('python', ['-u', SERVER_PATH], {
    env: { ...process.env, BANK_PORT: String(port), BANK_DB: path.join(tmpDir, 'bank.db'), BANK_TOKEN: '' },
    stdio: 'ignore',
  });
  try {
    await waitForHealth(baseUrl);
    const res = await (await fetch(baseUrl + '/add', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        items: [
          { stem: '以下关于CHAP认证过程的描述，正确的是？', qtype: '单选题', texts: ['选项1', '选项2'] },
          { stem: '以下关于AAA授权方式的描述，正确的有？', qtype: '多选题', texts: ['只有1项'] },
          { stem: '两空题目___与___。', qtype: '填空题', texts: ['缺第二空'] },
          { stem: '、数据链路层负责将分组报文从源主机发送到目的主机 。( )', qtype: '判断题', texts: ['错误'] },
          { stem: '、VRP______级用户命令。（ ）', qtype: '填空题', texts: ['管理'] },
        ],
      }),
    })).json();
    assert.equal(res.inserted, 2, '服务端应只接收合规的 2 条，拦截 3 条结构异常数据');

    // 老客户端再次以脏前缀提交合并
    const resDirtyMerge = await (await fetch(baseUrl + '/add', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        items: [
          { stem: '、数据链路层负责将分组报文从源主机发送到目的主机 。( )', qtype: '判断题', texts: ['错误'] },
        ],
      }),
    })).json();
    assert.equal(resDirtyMerge.merged, 1);

    const exp = await (await fetch(baseUrl + '/export')).json();
    const link = exp.items.find((x) => x.stem.includes('数据链路层'));
    const vrp = exp.items.find((x) => x.stem.includes('VRP'));
    assert.equal(link.stem, '数据链路层负责将分组报文从源主机发送到目的主机。');
    assert.equal(vrp.stem, 'VRP___级用户命令。');
    assert.equal(link.votes, 2);
  } finally {
    try { proc.kill(); } catch (e) {}
    await new Promise((r) => setTimeout(r, 200));
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) {}
  }
});

test('历史脏题干自动迁移：本地 repairKnownBankStems 与服务端 migrate_clean_stems 清洗并合并去重', async () => {
  // A. 本地老旧 KNOWN_BANK 自动迁移与去重
  const store = new Map();
  store.set('taoke_known_v1', JSON.stringify({
    '数据链路层负责将分组报文从源主机发送到目的主机': {
      stem: '、数据链路层负责将分组报文从源主机发送到目的主机 。',
      qtype: '判断题',
      texts: ['错误'],
      ts: 1000,
    },
    '交换机不能对数据帧进行交换判断题': {
      stem: '1、交换机不能对数据帧进行交换。(判断题)',
      qtype: '判断题',
      texts: ['错误'],
      ts: 1001,
    },
    '交换机不能对数据帧进行交换': {
      stem: '交换机不能对数据帧进行交换',
      qtype: '判断题',
      texts: ['错误'],
      ts: 2000,
    },
  }));

  const env = loadTaokeEnv({ store });
  try {
    const saved = JSON.parse(store.get('taoke_known_v1'));
    assert.equal(saved['数据链路层负责将分组报文从源主机发送到目的主机'].stem, '数据链路层负责将分组报文从源主机发送到目的主机。');
    assert.equal(saved['交换机不能对数据帧进行交换判断题'], undefined, '老括注后缀 key 应自动合并进干净规范 key');
    assert.equal(saved['交换机不能对数据帧进行交换'].candidates.length, 1, '合并后重复候选应自动去重成 1 条');
    assert.equal(env.api.repairLocalBank(), 0, '再次调用迁移函数应保持幂等无改动');
  } finally {
    env.cleanup();
  }

  // B. 服务端启动自动清洗数据库中的前导顿号与括注合并去重
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'taoke-migrate-srv-'));
  const dbPath = path.join(tmpDir, 'bank.db');
  execFileSync('python', [
    '-c',
    `import sqlite3, json
c = sqlite3.connect(${JSON.stringify(dbPath)})
c.execute("CREATE TABLE answers(id INTEGER PRIMARY KEY, stem_norm TEXT NOT NULL, stem TEXT, qtype TEXT, ans_texts TEXT NOT NULL, ans_key TEXT NOT NULL, votes INTEGER DEFAULT 1, updated_at TEXT, UNIQUE(stem_norm, ans_key))")
c.execute("INSERT INTO answers VALUES(1, '数据链路层工作在哪一层', '、数据链路层工作在哪一层。', '单选题', ?, '第二层', 2, '2026-11-29T00:00:00Z')", (json.dumps(['第二层']),))
c.execute("INSERT INTO answers VALUES(2, '交换机工作在哪一层单选题', '1、交换机工作在哪一层（单选题）', '单选题', ?, '数据链路层', 1, '2026-11-29T01:00:00Z')", (json.dumps(['数据链路层']),))
c.execute("INSERT INTO answers VALUES(3, '交换机工作在哪一层', '交换机工作在哪一层', '单选题', ?, '数据链路层', 3, '2026-11-30T00:00:00Z')", (json.dumps(['数据链路层']),))
c.execute("INSERT INTO answers VALUES(4, '80211无线局域网协议使用什么机制', '、802.11无线局域网协议使用什么机制？（单选题）', '单选题', ?, 'CSMA/CA', 2, '2026-11-29T02:00:00Z')", (json.dumps(['CSMA/CA']),))
c.commit()`,
  ]);

  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const proc = spawn('python', ['-u', SERVER_PATH], {
    env: { ...process.env, BANK_PORT: String(port), BANK_DB: dbPath, BANK_TOKEN: '' },
    stdio: 'ignore',
  });
  try {
    await waitForHealth(baseUrl);
    const exp = await (await fetch(baseUrl + '/export')).json();
    assert.equal(exp.items.length, 3, '老括注脏条目应自动与干净同题合并，且保留其余条目');
    const linkItem = exp.items.find((x) => x.stem.includes('数据链路层'));
    const swItem = exp.items.find((x) => x.stem.includes('交换机'));
    const wifiItem = exp.items.find((x) => x.stem.includes('802.11'));
    assert.equal(linkItem.stem, '数据链路层工作在哪一层。');
    assert.equal(swItem.stem, '交换机工作在哪一层');
    assert.equal(swItem.votes, 4, '合并后的命中票数应累加 (1+3)');
    assert.equal(wifiItem && wifiItem.stem, '802.11无线局域网协议使用什么机制？', '剥除前导顿号与括注时须保留 802.11 前缀');
    const sr = await (await fetch(baseUrl + '/search?q=' + encodeURIComponent('802.11无线局域网协议使用什么机制？'))).json();
    assert.deepEqual(sr.texts, ['CSMA/CA']);
  } finally {
    try { proc.kill(); } catch (e) {}
    await new Promise((r) => setTimeout(r, 200));
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) {}
  }
});

test('repairRemoteBank：兼容不更新旧stem的旧版私有云接口，先删后重插安全清洗脏题干', async () => {
  let rows = [
    { id: 1, stem: '、数据链路层负责将分组报文从源主机发送到目的主机。', qtype: '判断题', texts: ['错误'] },
    { id: 2, stem: '1、VLAN的中文名称是？（单选题）', qtype: '单选题', texts: ['虚拟局域网'] },
    { id: 3, stem: 'VLAN的中文名称是？', qtype: '单选题', texts: ['虚拟局域网'] },
  ];
  let nextId = 4;
  const norm = (s) => ('' + s).replace(/[^\u4e00-\u9fa5A-Za-z0-9]/g, '').toLowerCase();

  const env = loadTaokeEnv({
    onXhr: (opts) => {
      if (opts.url.endsWith('/export')) return { status: 200, body: { count: rows.length, items: rows } };
      if (opts.url.endsWith('/add')) {
        const items = JSON.parse(opts.data || '{}').items || [];
        items.forEach((it) => {
          const sn = norm(it.stem);
          const ak = it.texts.map(norm).sort().join('|');
          // 刻意模拟旧服务端：若同一 stem_norm 已存在则保留旧 stem 不更新，从而检验删旧重插兜底分支
          const hit = rows.find((r) => norm(r.stem) === sn && r.texts.map(norm).sort().join('|') === ak);
          if (!hit) rows.push({ id: nextId++, stem: it.stem, qtype: it.qtype, texts: it.texts });
        });
        return { status: 200, body: { ok: true, added: items.length } };
      }
      if (opts.url.endsWith('/del')) {
        const { id } = JSON.parse(opts.data || '{}');
        rows = rows.filter((r) => r.id !== id);
        return { status: 200, body: { ok: true, deleted: 1 } };
      }
      return { status: 200, body: {} };
    },
  });

  try {
    env.api.cfg.bankURL = 'https://bank.legacy.local';
    const r = await env.api.repairRemoteBank();
    assert.equal(r.ok, true);
    assert.equal(r.remainingDirty, 0);
    assert.equal(rows.length, 2, '合并重复并洗净后应仅剩 2 条干净条目');
    assert.ok(rows.some((x) => x.stem === '数据链路层负责将分组报文从源主机发送到目的主机。'));
    assert.ok(rows.some((x) => x.stem === 'VLAN的中文名称是？'));
  } finally {
    env.cleanup();
  }
});

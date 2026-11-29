import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';

const SCRIPT_PATH = path.resolve(import.meta.dirname, '..', 'taoke.user.js');

function loadTaokeInDom({ mockFetch } = {}) {
  const code = fs.readFileSync(SCRIPT_PATH, 'utf8');
  const dom = new JSDOM('<!DOCTYPE html><html><body><div class="catalog-tree"><div class="tree-node-content">第3章 交换技术 · 随堂测验</div></div><div id="quiz-root"></div></body></html>', {
    url: 'https://shixizhi.huawei.com/iexam/course/study',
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
  const origSetInterval = globalThis.setInterval;
  const origClearInterval = globalThis.clearInterval;
  const origSetTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;

  const trackedSetInterval = (fn, ms, ...args) => { const id = origSetInterval(fn, ms, ...args); intervals.add(id); return id; };
  const trackedClearInterval = (id) => { intervals.delete(id); return origClearInterval(id); };
  const trackedSetTimeout = (fn, ms, ...args) => {
    const id = origSetTimeout((...a) => { timeouts.delete(id); fn(...a); }, ms, ...args);
    timeouts.add(id);
    return id;
  };
  const trackedClearTimeout = (id) => { timeouts.delete(id); return origClearTimeout(id); };

  window.setInterval = trackedSetInterval;
  window.clearInterval = trackedClearInterval;
  window.setTimeout = trackedSetTimeout;
  window.clearTimeout = trackedClearTimeout;

  const store = new Map();
  const sandbox = {
    window,
    self: window,
    top: window,
    parent: window,
    unsafeWindow: window,
    document,
    location: window.location,
    navigator: window.navigator,
    history: window.history,
    console,
    setTimeout: trackedSetTimeout,
    clearTimeout: trackedClearTimeout,
    setInterval: trackedSetInterval,
    clearInterval: trackedClearInterval,
    Event: window.Event,
    CustomEvent: window.CustomEvent,
    MouseEvent: window.MouseEvent,
    PointerEvent: window.MouseEvent,
    KeyboardEvent: window.KeyboardEvent,
    InputEvent: window.InputEvent,
    FocusEvent: window.FocusEvent,
    CompositionEvent: window.CompositionEvent,
    HTMLInputElement: window.HTMLInputElement,
    HTMLTextAreaElement: window.HTMLTextAreaElement,
    HTMLElement: window.HTMLElement,
    Node: window.Node,
    MutationObserver: window.MutationObserver,
    localStorage: window.localStorage,
    sessionStorage: window.sessionStorage,
    GM_getValue: (k, d) => (store.has(k) ? store.get(k) : d),
    GM_setValue: (k, v) => { store.set(k, v); },
    GM_addStyle: () => {},
    GM_registerMenuCommand: () => {},
    GM_xmlhttpRequest: (opts) => {
      trackedSetTimeout(async () => {
        const res = mockFetch ? await mockFetch(opts) : { status: 200, body: {} };
        opts.onload && opts.onload({ status: res.status ?? 200, responseText: typeof res.body === 'string' ? res.body : JSON.stringify(res.body) });
      }, 0);
    },
  };

  vm.runInNewContext(code, sandbox, { filename: 'taoke.user.js' });

  const cleanup = () => {
    try { window.__TAOKE?.stop?.(); } catch (e) {}
    for (const id of intervals) origClearInterval(id);
    for (const id of timeouts) origClearTimeout(id);
    intervals.clear();
    timeouts.clear();
    dom.window.close();
  };

  return { dom, window, document, api: window.__TAOKE, cleanup };
}

test('ai 模式下首轮未满分后读取最新答题详情标准答案（含判断/乱序单选/多选/双空全称），二轮零 AI 调用直接满分', async () => {
  let round = 1;
  let aiCallsRound1 = 0;
  let aiCallsRound2 = 0;

  const ctx = loadTaokeInDom({
    mockFetch: async (opts) => {
      if (opts.url.includes('/search')) return { status: 200, body: {} };
      if (opts.url.includes('/add')) return { status: 200, body: { ok: true } };
      if (opts.url.includes('/chat/completions')) {
        if (round === 1) aiCallsRound1++;
        else aiCallsRound2++;
        const req = JSON.parse(opts.data || '{}');
        const prompt = req.messages?.[req.messages.length - 1]?.content || '';
        // 第一轮：AI 刻意在判断/单选/多选/填空第1空答错或格式不符
        if (prompt.includes('第1/4题')) return { status: 200, body: { choices: [{ message: { content: 'A' } }] } };
        if (prompt.includes('第2/4题')) return { status: 200, body: { choices: [{ message: { content: 'A' } }] } };
        if (prompt.includes('第3/4题')) return { status: 200, body: { choices: [{ message: { content: 'AB' } }] } };
        if (prompt.includes('第4/4题')) return { status: 200, body: { choices: [{ message: { content: 'MSTI\nInstance ID' } }] } };
      }
      return { status: 200, body: {} };
    },
  });

  try {
    const { document, api } = ctx;
    Object.assign(api.cfg, {
      provider: 'custom',
      keys: { custom: 'mock-key' },
      baseURL: 'https://mock.invalid/v1',
      model: 'mock-model',
      answerSource: 'ai',
    });

    const root = document.getElementById('quiz-root');
    const questions = [
      {
        index: 1,
        type: '判断题',
        stem: 'STP网络中，根桥故障会导致约30s的恢复时间。（判断题）',
        // 无字母前缀，还原真实判断题结构
        options: [
          { letter: '', text: '正确', isCorrect: false },
          { letter: '', text: '错误', isCorrect: true },
        ],
        correctText: '错误',
        explain: '根桥故障恢复约50s，故错误。',
      },
      {
        index: 2,
        type: '单选题',
        stem: '关于链路聚合手工模式，以下说法正确的是？（单选题）',
        optionsRound1: [
          { letter: 'A', text: '设备间通过LACPDU报文交互' },
          { letter: 'B', text: '活动接口上限阈值可自动调整' },
          { letter: 'C', text: 'Eth-Trunk的建立和成员接口加入均由手动配置' },
        ],
        // 第二轮重测故意打乱选项顺序：正确答案被放到 B 位（区别于第1轮 AI 盲猜的 A）
        optionsRound2: [
          { letter: 'A', text: '设备间通过LACPDU报文交互' },
          { letter: 'B', text: 'Eth-Trunk的建立和成员接口加入均由手动配置' },
          { letter: 'C', text: '活动接口上限阈值可自动调整' },
        ],
        correctLetterR1: 'C',
        correctText: 'Eth-Trunk的建立和成员接口加入均由手动配置',
        explain: '手工模式均由手动配置，正确答案在资料中为C选项。',
      },
      {
        index: 3,
        type: '多选题',
        stem: '当STP网络发生拓扑变化时，可能会出现以下哪些情况？（多选题）',
        options: [
          { letter: 'A', text: '根桥故障恢复约50s' },
          { letter: 'B', text: '直连链路故障约30s恢复' },
          { letter: 'C', text: '非直连链路故障约50s恢复' },
          { letter: 'D', text: 'MAC地址表错误影响转发' },
        ],
        correctLetterR1: 'ABCD',
        explain: 'ABCD均正确。',
      },
      {
        index: 4,
        type: '填空题',
        stem: 'MSTP把一个交换网络划分成多个域，每个域内形成多棵生成树，每棵生成树都称为一个___，其使用___标识。（填空题）',
        expected: ['MSTI（Multiple Spanning Tree Instance多生成树实例）', 'Instance ID'],
        explain: '答案为MSTI（Multiple Spanning Tree Instance多生成树实例）；Instance ID。',
      },
    ];

    let curIdx = 1;
    let mode = 'answering'; // answering | result | detail
    let bestScore = 0;
    let roundAnswers = { 1: [], 2: [], 3: [], 4: ['', ''] };
    let submittedSnapshots = [];

    function scoreForRound(ans) {
      let s = 0;
      if (ans[1].length === 1 && ans[1][0] === '错误') s += 10;
      if (ans[2].length === 1 && ans[2][0] === 'Eth-Trunk的建立和成员接口加入均由手动配置') s += 10;
      if (ans[3].length === 4) s += 10;
      if (ans[4][0] === 'MSTI（Multiple Spanning Tree Instance多生成树实例）') s += 5;
      if (ans[4][1] === 'Instance ID') s += 5;
      return s;
    }

    function render() {
      const qObj = questions[curIdx - 1];
      if (mode === 'answering') {
        const opts = qObj.index === 2
          ? (round === 1 ? qObj.optionsRound1 : qObj.optionsRound2)
          : (qObj.options || []);
        root.innerHTML = `
          <div class="test-content">
            <div class="quiz-head">
              <span class="type-name">${qObj.type}</span>
              <span>第${qObj.index}/4题</span>
              <span class="answered-count">已答：${Object.values(roundAnswers).filter((v) => Array.isArray(v) && v.some(Boolean)).length} / 4</span>
              ${qObj.index === 4 ? '<button class="top-submit-btn">交卷</button>' : ''}
            </div>
            <div class="subject-title">${qObj.index}、${qObj.stem}</div>
            <div class="q-body"></div>
            <div class="subject-btns">
              ${qObj.index > 1 ? '<div class="subject-btn">上一题</div>' : ''}
              ${qObj.index < 4 ? '<div class="subject-btn">下一题</div>' : ''}
            </div>
          </div>
        `;
        const body = root.querySelector('.q-body');
        if (qObj.type !== '填空题') {
          const inpType = qObj.type === '多选题' ? 'checkbox' : 'radio';
          opts.forEach((opt) => {
            const item = document.createElement('div');
            item.className = 'option-list-item';
            const label = document.createElement('label');
            label.className = 'option-list';
            const inp = document.createElement('input');
            inp.type = inpType;
            inp.name = `q-${qObj.index}`;
            inp.checked = roundAnswers[qObj.index].includes(opt.text);
            inp.addEventListener('change', () => {
              if (inpType === 'radio') {
                roundAnswers[qObj.index] = [opt.text];
              } else {
                const set = new Set(roundAnswers[qObj.index]);
                if (inp.checked) set.add(opt.text);
                else set.delete(opt.text);
                roundAnswers[qObj.index] = [...set];
              }
              const cnt = root.querySelector('.answered-count');
              if (cnt) cnt.textContent = `已答：${Object.values(roundAnswers).filter((v) => Array.isArray(v) && v.some(Boolean)).length} / 4`;
            });
            const ord = document.createElement('span');
            ord.className = 'option-order-str';
            ord.textContent = opt.letter;
            const cnt = document.createElement('span');
            cnt.className = 'option-content';
            cnt.textContent = opt.text;
            label.append(inp, ...(opt.letter ? [ord] : []), cnt);
            item.append(label);
            body.append(item);
          });
        } else {
          const wrap = document.createElement('div');
          wrap.id = 'fill-blanks-label';
          [0, 1].forEach((i) => {
            const gapItem = document.createElement('div');
            gapItem.className = 'gap-item';
            const inp = document.createElement('input');
            inp.type = 'text';
            inp.placeholder = '请输入答案';
            inp.className = 'kltCourse-input';
            inp.value = roundAnswers[4][i] || '';
            inp.addEventListener('blur', () => { roundAnswers[4][i] = inp.value; });
            gapItem.append(inp);
            wrap.append(gapItem);
          });
          body.append(wrap);
        }
        const nextBtn = Array.from(root.querySelectorAll('.subject-btn')).find((el) => el.textContent.trim() === '下一题');
        if (nextBtn) nextBtn.addEventListener('click', () => { curIdx++; render(); });
        const subBtn = root.querySelector('.top-submit-btn');
        if (subBtn) {
          subBtn.addEventListener('click', () => {
            const s = scoreForRound(roundAnswers);
            if (s > bestScore) bestScore = s;
            submittedSnapshots.push({ round, score: s, ans: structuredClone(roundAnswers) });
            mode = 'result';
            render();
          });
        }
      } else if (mode === 'result') {
        const perfect = bestScore >= 40;
        root.innerHTML = `
          <div class="score">${24} / 40</div>
          <div class="${perfect ? 'greenScore' : 'redScore'}">${bestScore}</div>
          <div>${perfect ? '通过' : '未通过'}</div>
          <button class="start-test">再测一次</button>
          <button class="start-test">最新答题详情</button>
        `;
        const [retryBtn, detailBtn] = root.querySelectorAll('.start-test');
        retryBtn.addEventListener('click', () => {
          round += 1;
          curIdx = 1;
          roundAnswers = { 1: [], 2: [], 3: [], 4: ['', ''] };
          mode = 'answering';
          render();
        });
        detailBtn.addEventListener('click', () => {
          curIdx = 1;
          mode = 'detail';
          render();
        });
      } else if (mode === 'detail') {
        const qSnap = submittedSnapshots[submittedSnapshots.length - 1].ans;
        const qAns = qSnap[qObj.index];
        let parseHtml = '';
        let bodyHtml = '';
        if (qObj.type !== '填空题') {
          const opts = qObj.index === 2 ? qObj.optionsRound1 : qObj.options;
          const inpType = qObj.type === '多选题' ? 'checkbox' : 'radio';
          bodyHtml = opts.map((o) => `
            <div class="option-list-item">
              <label class="option-list">
                <input type="${inpType}" ${qAns.includes(o.text) ? 'checked' : ''} />
                ${o.letter ? `<span class="option-order-str">${o.letter}.</span>` : ''}
                <span class="option-content">${o.text}</span>
              </label>
            </div>
          `).join('');
          const isQRight = qObj.index === 1
            ? qAns[0] === '错误'
            : qObj.index === 2
              ? qAns[0] === qObj.correctText
              : qAns.length === 4;
          const qScore = isQRight ? 10 : 0;
          const rightDisp = qObj.index === 1 ? qObj.correctText : qObj.correctLetterR1;
          parseHtml = `
            <div class="subject-parses-wrapper">
              <div>${isQRight ? '恭喜您，答对了！' : '太遗憾，答错了！'} 我的得分：${qScore}分 正确答案：${rightDisp}</div>
              <div>答案解析：</div>
              <div>${qObj.explain}</div>
            </div>
          `;
        } else {
          const b0Ok = qAns[0] === qObj.expected[0];
          const b1Ok = qAns[1] === qObj.expected[1];
          const qScore = (b0Ok ? 5 : 0) + (b1Ok ? 5 : 0);
          bodyHtml = `
            <div id="fill-blanks-label">
              <div class="option-label-default ${b0Ok ? 'fill-blanks-input-true' : 'fill-blanks-input-false'}">
                <input type="text" class="kltCourse-input" value="${qAns[0] || ''}" disabled />
                <div class="correct-answer">正确答案：${qObj.expected[0]}</div>
              </div>
              <div class="option-label-default ${b1Ok ? 'fill-blanks-input-true' : 'fill-blanks-input-false'}">
                <input type="text" class="kltCourse-input" value="${qAns[1] || ''}" disabled />
                <div class="correct-answer">正确答案：${qObj.expected[1]}</div>
              </div>
            </div>
          `;
          parseHtml = `
            <div class="subject-parses-wrapper">
              <div>${(b0Ok && b1Ok) ? '恭喜您，答对了！ ' : ''}我的得分：${qScore}分</div>
              <div>答案解析：</div>
              <div>${qObj.explain}</div>
            </div>
          `;
        }

        root.innerHTML = `
          <div class="test-content">
            <button class="goto-score">&lt; 返回</button>
            <div class="quiz-head">
              <span class="type-name">${qObj.type}</span>
              <span>第${qObj.index}/4题</span>
            </div>
            <div class="subject-title">${qObj.index}、${qObj.stem}</div>
            <div class="q-body">${bodyHtml}</div>
            <div class="subject-btns">
              ${qObj.index < 4 ? '<div class="subject-btn">下一题</div>' : ''}
            </div>
            ${parseHtml}
          </div>
        `;
        const nextBtn = Array.from(root.querySelectorAll('.subject-btn')).find((el) => el.textContent.trim() === '下一题');
        if (nextBtn) nextBtn.addEventListener('click', () => { curIdx++; render(); });
        root.querySelector('.goto-score').addEventListener('click', () => { mode = 'result'; render(); });
      }
    }

    render();
    await api.solveQuiz();

    assert.equal(submittedSnapshots.length, 2, '应在第一轮未满分读取详情后发起第二轮重测并交卷');
    assert.equal(submittedSnapshots[0].score, 5, '第一轮因判错且填空第1空简写只得 5 分');
    assert.equal(submittedSnapshots[1].score, 40, '第二轮利用详情提取的全部标准答案（含判断/乱序单选/多选/双空全称）必须拿满 40 分');
    assert.equal(aiCallsRound1, 4, '第一轮应调用 4 次 AI');
    assert.equal(aiCallsRound2, 0, '第二轮即便是纯 ai 模式也必须全部命中已知正确，零次重复调用 AI');
  } finally {
    ctx.cleanup();
  }
});

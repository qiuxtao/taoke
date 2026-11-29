import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';

const SCRIPT_PATH = path.resolve(import.meta.dirname, '..', 'taoke.user.js');

function loadTaokeInDom({ url = 'https://shixizhi.huawei.com/iexam/course/study', mockFetch } = {}) {
  const code = fs.readFileSync(SCRIPT_PATH, 'utf8');
  const dom = new JSDOM('<!DOCTYPE html><html><body><div class="catalog-tree"><div class="tree-node-content">随堂测验</div></div><div id="quiz-root"></div></body></html>', {
    url,
    pretendToBeVisual: true,
    runScripts: 'outside-only',
  });

  const { window } = dom;
  const { document } = window;

  // JSDOM 不实现 innerText 与布局尺寸：补齐基础读写与可见性判定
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

  const trackedSetInterval = (fn, ms, ...args) => {
    const id = origSetInterval(fn, ms, ...args);
    intervals.add(id);
    return id;
  };
  const trackedClearInterval = (id) => {
    intervals.delete(id);
    return origClearInterval(id);
  };
  const trackedSetTimeout = (fn, ms, ...args) => {
    const id = origSetTimeout((...a) => {
      timeouts.delete(id);
      fn(...a);
    }, ms, ...args);
    timeouts.add(id);
    return id;
  };
  const trackedClearTimeout = (id) => {
    timeouts.delete(id);
    return origClearTimeout(id);
  };

  window.setInterval = trackedSetInterval;
  window.clearInterval = trackedClearInterval;
  window.setTimeout = trackedSetTimeout;
  window.clearTimeout = trackedClearTimeout;

  const store = new Map();
  const gmXhr = (opts) => {
    const handle = async () => {
      if (mockFetch) {
        const res = await mockFetch(opts);
        opts.onload && opts.onload({ status: res.status ?? 200, responseText: typeof res.body === 'string' ? res.body : JSON.stringify(res.body) });
      } else {
        opts.onload && opts.onload({ status: 200, responseText: '{}' });
      }
    };
    trackedSetTimeout(handle, 0);
  };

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
    GM_xmlhttpRequest: gmXhr,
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

test('clickReal 点击内嵌 input 的 label 只触发一次 click 与一次 change，不触发二次激活', () => {
  const ctx = loadTaokeInDom();
  try {
    const { document, api } = ctx;
    const root = document.getElementById('quiz-root');
    root.innerHTML = `
      <div class="option-list-item">
        <label class="option-list">
          <input type="radio" name="q1" class="kltCourse-radio-input" value="B" />
          <span class="option-order-str">B</span>
          <span class="option-content">正确选项</span>
        </label>
      </div>
    `;
    const item = root.querySelector('.option-list-item');
    const label = root.querySelector('label.option-list');
    const input = root.querySelector('input[type="radio"]');

    let labelClicks = 0;
    let itemClicks = 0;
    let changes = 0;
    label.addEventListener('click', () => { labelClicks += 1; });
    item.addEventListener('click', () => { itemClicks += 1; });
    input.addEventListener('change', () => { changes += 1; });

    api.clickReal(label);

    assert.equal(input.checked, true, '内部 radio 必须被选中');
    assert.equal(labelClicks, 1, 'label 上的 click 监听器只能触发 1 次');
    assert.equal(itemClicks, 1, 'option-list-item 上的 click 监听器只能触发 1 次');
    assert.equal(changes, 1, 'input change 事件应准确触发 1 次');
  } finally {
    ctx.cleanup();
  }
});

test('fillGapInput 不发送 compositionstart/Enter 污染事件，并可正常触发 Vue 风格的 input 与 blur 模型更新', async () => {
  const ctx = loadTaokeInDom();
  try {
    const { document, api } = ctx;
    const root = document.getElementById('quiz-root');
    root.innerHTML = `<div class="gap-list"><div class="gap-item"><input type="text" placeholder="请输入答案" class="kltCourse-input" value="旧值" /></div></div>`;
    const input = root.querySelector('input.kltCourse-input');

    const seenEvents = [];
    let modelValue = '';
    let composing = false;

    input.addEventListener('compositionstart', () => { composing = true; seenEvents.push('compositionstart'); });
    input.addEventListener('compositionend', () => { composing = false; seenEvents.push('compositionend'); });
    input.addEventListener('keyup', (e) => { seenEvents.push(`keyup:${e.key}`); });
    input.addEventListener('input', (e) => {
      seenEvents.push('input');
      if (!composing) modelValue = e.target.value;
    });
    input.addEventListener('change', () => { seenEvents.push('change'); });
    input.addEventListener('blur', () => { seenEvents.push('blur'); });

    await api.fillGapInput(input, 'monitor');

    assert.equal(input.value, 'monitor', '输入框 DOM 值应更新为新答案');
    assert.equal(modelValue, 'monitor', '前端模型值应在未被 composing 锁住时更新');
    assert.equal(seenEvents.includes('compositionstart'), false, '不应伪造 compositionstart 触发合成输入锁');
    assert.equal(seenEvents.includes('compositionend'), false, '不应伪造 compositionend');
    assert.equal(seenEvents.includes('keyup:Enter'), false, '不应触发回车键事件');
    assert.ok(seenEvents.includes('input'), '应触发 input 事件');
    assert.ok(seenEvents.includes('change'), '应触发 change 事件');
    assert.ok(seenEvents.includes('blur'), '应触发 blur 失焦提交事件');
  } finally {
    ctx.cleanup();
  }
});

test('solveQuiz 连续作答单选与多道 DOM 复用填空题后交卷，全部题目（不止最后一题）均写入提交模型', async () => {
  const questions = [
    {
      index: 1,
      type: '单选题',
      stem: '第一题：HTTP 默认端口是？',
      options: [
        { letter: 'A', text: '21' },
        { letter: 'B', text: '80' },
      ],
      expected: 'B',
    },
    {
      index: 2,
      type: '填空题',
      stem: '第二题：VRP 最低级别是 ____ 级。',
      expected: 'monitor',
    },
    {
      index: 3,
      type: '填空题',
      stem: '第三题：最高配置权限是 ____ 级。',
      expected: 'manage',
    },
  ];

  const ctx = loadTaokeInDom({
    mockFetch: async (opts) => {
      if (opts.url.includes('/search')) return { status: 200, body: {} };
      if (opts.url.includes('/add')) return { status: 200, body: { ok: true } };
      if (opts.url.includes('/chat/completions')) {
        const req = JSON.parse(opts.data || '{}');
        const prompt = req.messages?.[req.messages.length - 1]?.content || '';
        if (prompt.includes('第一题')) return { status: 200, body: { choices: [{ message: { content: 'B' } }] } };
        if (prompt.includes('第二题')) return { status: 200, body: { choices: [{ message: { content: 'monitor' } }] } };
        if (prompt.includes('第三题')) return { status: 200, body: { choices: [{ message: { content: 'manage' } }] } };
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
      quizRetryMax: 0,
    });

    const root = document.getElementById('quiz-root');
    const examAnswerModel = { 1: '', 2: '', 3: '' };
    let submittedPayload = null;
    let curPos = 0;
    let q1LabelClicks = 0;
    let composing = false;

    // 刻意在切题过程中复用同一个 <input class="kltCourse-input"> DOM 节点，还原真实 Vue 无 :key 复用场景
    const reusedGapInput = document.createElement('input');
    reusedGapInput.type = 'text';
    reusedGapInput.placeholder = '请输入答案';
    reusedGapInput.className = 'kltCourse-input';
    reusedGapInput.addEventListener('compositionstart', () => { composing = true; });
    reusedGapInput.addEventListener('compositionend', () => { composing = false; });
    reusedGapInput.addEventListener('input', (e) => {
      const q = questions[curPos];
      if (!composing && q && q.type === '填空题') {
        examAnswerModel[q.index] = e.target.value;
        updateAnsweredCount();
      }
    });
    reusedGapInput.addEventListener('blur', (e) => {
      const q = questions[curPos];
      if (q && q.type === '填空题' && e.target.value) {
        examAnswerModel[q.index] = e.target.value;
        updateAnsweredCount();
      }
    });

    function answeredTotal() {
      return Object.values(examAnswerModel).filter((v) => v !== '').length;
    }

    function updateAnsweredCount() {
      const el = root.querySelector('.answered-count');
      if (el) el.textContent = `已答：${answeredTotal()} / ${questions.length}`;
    }

    function renderQuestion() {
      const q = questions[curPos];
      root.innerHTML = `
        <div class="test-content">
          <div class="quiz-head">
            <span class="type-name">${q.type}</span>
            <span class="q-progress">第${q.index}/${questions.length}题</span>
            <span class="answered-count">已答：${answeredTotal()} / ${questions.length}</span>
          </div>
          <div class="subject-title">${q.stem}</div>
          <div class="q-body"></div>
          <div class="subject-btns">
            <div class="subject-btn">上一题</div>
            ${q.index < questions.length ? '<div class="subject-btn">下一题</div>' : ''}
          </div>
          <p class="submit-btn">交卷</p>
        </div>
      `;
      const body = root.querySelector('.q-body');
      if (q.type === '单选题') {
        const list = document.createElement('div');
        list.className = 'option-list-wrap';
        q.options.forEach((opt) => {
          const item = document.createElement('div');
          item.className = 'option-list-item';
          const label = document.createElement('label');
          label.className = 'option-list';
          const radio = document.createElement('input');
          radio.type = 'radio';
          radio.name = `q-${q.index}`;
          radio.className = 'kltCourse-radio-input';
          if (examAnswerModel[q.index] === opt.letter) {
            radio.checked = true;
            label.classList.add('checked');
          }
          // 模拟真实组件在选项上挂 toggle/选定逻辑：单点生效，重触发则告警记录
          label.addEventListener('click', () => {
            q1LabelClicks += 1;
            examAnswerModel[q.index] = opt.letter;
            label.classList.add('checked');
            updateAnsweredCount();
          });
          const ord = document.createElement('span');
          ord.className = 'option-order-str';
          ord.textContent = opt.letter;
          const cnt = document.createElement('span');
          cnt.className = 'option-content';
          cnt.textContent = opt.text;
          label.append(radio, ord, cnt);
          item.append(label);
          list.append(item);
        });
        body.append(list);
      } else {
        const gapList = document.createElement('div');
        gapList.className = 'gap-list';
        const gapItem = document.createElement('div');
        gapItem.className = 'gap-item';
        const num = document.createElement('span');
        num.textContent = '1';
        // 切题复用同一 DOM 节点，但把展示值同步为当前新题模型值（即空字符串）
        reusedGapInput.value = examAnswerModel[q.index] || '';
        gapItem.append(num, reusedGapInput);
        gapList.append(gapItem);
        body.append(gapList);
      }

      const nextBtn = Array.from(root.querySelectorAll('.subject-btn')).find((el) => el.textContent.trim() === '下一题');
      if (nextBtn) {
        nextBtn.addEventListener('click', () => {
          if (curPos < questions.length - 1) {
            curPos += 1;
            renderQuestion();
          }
        });
      }

      const subBtn = root.querySelector('.submit-btn');
      subBtn.addEventListener('click', () => {
        root.innerHTML += `
          <div class="kltCourse-modal-root">
            <div>确认要提交测验吗？</div>
            <button class="kltCourse-btn-primary">确 认</button>
          </div>
        `;
        root.querySelector('.kltCourse-btn-primary').addEventListener('click', () => {
          submittedPayload = { ...examAnswerModel };
          root.innerHTML = `<div class="score">30 / 30</div><div class="greenScore">30</div><div>通过</div><button class="start-test">再测一次</button>`;
        });
      });
    }

    renderQuestion();
    await api.solveQuiz();

    assert.deepEqual(submittedPayload, { 1: 'B', 2: 'monitor', 3: 'manage' }, '提交模型必须包含全部 3 题答案，不能只有最后一题有效');
    assert.equal(q1LabelClicks, 1, '单选题 label 点击事件在整题中应仅触发 1 次');
  } finally {
    ctx.cleanup();
  }
});


test('solveQuiz 适配单选 300ms 自动切题、双空填空失焦同步与跳过 disabled 交卷按钮', async () => {
  const ctx = loadTaokeInDom({
    mockFetch: async (opts) => {
      if (opts.url.includes('/search')) return { status: 200, body: {} };
      if (opts.url.includes('/add')) return { status: 200, body: { ok: true } };
      if (opts.url.includes('/chat/completions')) {
        const req = JSON.parse(opts.data || '{}');
        const prompt = req.messages?.[req.messages.length - 1]?.content || '';
        if (prompt.includes('第1/2题')) return { status: 200, body: { choices: [{ message: { content: 'A' } }] } };
        if (prompt.includes('第2/2题')) return { status: 200, body: { choices: [{ message: { content: '最优配置BPDU\n指定接口' } }] } };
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
      quizRetryMax: 0,
    });

    const root = document.getElementById('quiz-root');
    const answers = { 1: '', 2: ['', ''] };
    let cur = 1;
    let nextClicksOnQ1 = 0;
    let disabledSubmitClicks = 0;
    let submitted = null;

    function answeredCount() {
      let c = 0;
      if (answers[1]) c++;
      if (answers[2][0] && answers[2][1]) c++;
      return c;
    }

    function render() {
      if (cur === 1) {
        root.innerHTML = `
          <div class="test-content">
            <div class="quiz-head">
              <span class="type-name">单选题</span>
              <span>第1/2题</span>
              <span class="answered-count">已答：${answeredCount()} / 2</span>
            </div>
            <div class="subject-title">下列属于正确选项的是？</div>
            <div class="option-list-item"><label class="option-list"><input type="radio" name="q1"><span class="option-order-str">A</span><span class="option-content">正确描述</span></label></div>
            <div class="option-list-item"><label class="option-list"><input type="radio" name="q1"><span class="option-order-str">B</span><span class="option-content">错误描述</span></label></div>
            <div class="subject-btns"><div class="subject-btn">下一题</div></div>
            <button class="submit-btn" disabled>交卷</button>
          </div>
        `;
        root.querySelector('input[type="radio"]').addEventListener('change', () => {
          answers[1] = 'A';
          // 模拟实测平台在 300ms 内自动切到下一题
          setTimeout(() => { cur = 2; render(); }, 250);
        });
        root.querySelector('.subject-btn').addEventListener('click', () => { nextClicksOnQ1 += 1; });
      } else {
        root.innerHTML = `
          <div class="test-content">
            <div class="quiz-head">
              <span class="type-name">填空题</span>
              <span>第2/2题</span>
              <span class="answered-count">已答：${answeredCount()} / 2</span>
              <button class="top-submit-btn">交卷</button>
            </div>
            <div class="subject-title">非根桥有且只有 ___，根桥一般为 ___。</div>
            <div class="gap-list">
              <div class="gap-item"><span>1</span><input type="text" placeholder="请输入答案" class="kltCourse-input" /></div>
              <div class="gap-item"><span>2</span><input type="text" placeholder="请输入答案" class="kltCourse-input" /></div>
            </div>
            <button class="submit-btn" disabled>交卷</button>
          </div>
        `;
        const inputs = Array.from(root.querySelectorAll('input.kltCourse-input'));
        inputs.forEach((inp, idx) => {
          inp.addEventListener('blur', () => {
            answers[2][idx] = inp.value;
            const cnt = root.querySelector('.answered-count');
            if (cnt) cnt.textContent = `已答：${answeredCount()} / 2`;
          });
        });
        root.querySelector('.submit-btn').addEventListener('click', () => { disabledSubmitClicks += 1; });
        root.querySelector('.top-submit-btn').addEventListener('click', () => {
          root.innerHTML += `<div class="kltCourse-modal-root"><div>提示：确认要提交吗？</div><button class="kltCourse-btn-primary">确 认</button></div>`;
          root.querySelector('.kltCourse-btn-primary').addEventListener('click', () => {
            submitted = { q1: answers[1], q2: [...answers[2]] };
            root.innerHTML = `<div class="score">20 / 20</div><div class="greenScore">20</div><div>通过</div><button class="start-test">再测一次</button>`;
          });
        });
      }
    }

    render();
    await api.solveQuiz();

    assert.equal(nextClicksOnQ1, 0, '单选自动切题后不应再补点一次下一题');
    assert.equal(disabledSubmitClicks, 0, '底部 disabled 交卷按钮不应被优先误点');
    assert.deepEqual(submitted, { q1: 'A', q2: ['最优配置BPDU', '指定接口'] }, '两空均需在失焦同步后随有效交卷按钮一起提交');
  } finally {
    ctx.cleanup();
  }
});

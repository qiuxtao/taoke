import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT_PATH = path.resolve(__dirname, '..', 'taoke.user.js');
const SCRIPT_CODE = fs.readFileSync(SCRIPT_PATH, 'utf8');

function loadTaokeInDom(
  html = '<!doctype html><html><body></body></html>',
  url = 'https://talent.shixizhi.huawei.com/course/quiz-test',
  initialGm = {}
) {
  const dom = new JSDOM(html, {
    url,
    runScripts: 'dangerously',
    pretendToBeVisual: true,
  });
  const win = dom.window;
  const doc = win.document;

  const timers = new Set();
  const intervals = new Set();
  const origSetTimeout = win.setTimeout.bind(win);
  const origClearTimeout = win.clearTimeout.bind(win);
  const origSetInterval = win.setInterval.bind(win);
  const origClearInterval = win.clearInterval.bind(win);

  win.setTimeout = (fn, ms, ...args) => {
    const id = origSetTimeout(() => {
      timers.delete(id);
      if (typeof fn === 'function') fn(...args);
    }, ms);
    timers.add(id);
    return id;
  };
  win.clearTimeout = (id) => {
    timers.delete(id);
    return origClearTimeout(id);
  };
  win.setInterval = (fn, ms, ...args) => {
    const id = origSetInterval(fn, ms, ...args);
    intervals.add(id);
    return id;
  };
  win.clearInterval = (id) => {
    intervals.delete(id);
    return origClearInterval(id);
  };

  function isElementDisplayed(el) {
    let cur = el;
    while (cur && cur.nodeType === 1) {
      const style = win.getComputedStyle(cur);
      if (style.display === 'none' || style.visibility === 'hidden' || cur.hidden) return false;
      cur = cur.parentElement;
    }
    return el.isConnected;
  }

  // JSDOM 默认 offsetParent 为 null 且无 innerText，对齐脚本 vis() 与文本读取行为
  Object.defineProperty(win.HTMLElement.prototype, 'offsetParent', {
    configurable: true,
    get() {
      return isElementDisplayed(this) ? (this.parentElement || doc.body) : null;
    },
  });
  if (!Object.getOwnPropertyDescriptor(win.HTMLElement.prototype, 'innerText')) {
    Object.defineProperty(win.HTMLElement.prototype, 'innerText', {
      configurable: true,
      get() {
        return this.textContent || '';
      },
      set(v) {
        this.textContent = v;
      },
    });
  }
  win.HTMLElement.prototype.getBoundingClientRect = function getBoundingClientRect() {
    if (!isElementDisplayed(this)) {
      return { width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0 };
    }
    return { width: 120, height: 32, top: 10, left: 10, right: 130, bottom: 42 };
  };

  const gmStore = new Map(Object.entries(initialGm));
  win.unsafeWindow = win;
  win.GM_getValue = (k, def) => (gmStore.has(k) ? gmStore.get(k) : def);
  win.GM_setValue = (k, v) => { gmStore.set(k, v); };
  win.GM_xmlhttpRequest = () => {};

  win.eval(SCRIPT_CODE);

  return {
    dom,
    win,
    doc,
    cleanup() {
      try { win.__TAOKE?.stop?.(); } catch {}
      for (const id of timers) { try { origClearTimeout(id); } catch {} }
      for (const id of intervals) { try { origClearInterval(id); } catch {} }
      timers.clear();
      intervals.clear();
      try { dom.window.close(); } catch {}
    },
  };
}

test('交卷防竞态：平台确认时先清 localStorage 且 1.5s 异步回包，只点击 1 次确认并发出唯一全量请求', async () => {
  const initialKnown = {
    '以下哪项属于网络层协议': ['IP'],
    'ipv4地址长度为位二进制数': ['32'],
    'http默认端口号为': ['80'],
  };
  const { win, doc, cleanup } = loadTaokeInDom(
    undefined,
    undefined,
    { taoke_known_v1: JSON.stringify(initialKnown) }
  );
  try {
    const tk = win.__TAOKE;
    const storageKey = 'examResultId_race_001';
    const questions = [
      { idx: 1, type: '单选题', stem: '以下哪项属于网络层协议？', options: ['TCP', 'IP', 'HTTP'], answer: 'B' },
      { idx: 2, type: '填空题', stem: 'IPv4 地址长度为____位二进制数。', answer: '32' },
      { idx: 3, type: '填空题', stem: 'HTTP 默认端口号为____。', answer: '80' },
    ];

    const app = doc.createElement('div');
    app.id = 'app';
    doc.body.appendChild(app);

    let cur = 0;
    const answers = ['', '', ''];
    let submitBtnClicks = 0;
    let confirmBtnClicks = 0;
    let autoConfirmPollRuns = 0;
    let autoConfirmClickedDuringSubmit = false;
    const submittedPayloads = [];
    let autoTimer = null;

    function saveQuest2Local() {
      const saved = JSON.parse(win.localStorage.getItem(storageKey) || '[]');
      const existing = saved.find((item) => item.index === cur + 1);
      if (existing) existing.ans = answers[cur];
      else saved.push({ index: cur + 1, ans: answers[cur] });
      win.localStorage.setItem(storageKey, JSON.stringify(saved));
    }

    function goNext() {
      if (autoTimer) { win.clearTimeout(autoTimer); autoTimer = null; }
      saveQuest2Local();
      if (cur < questions.length - 1) {
        cur++;
        renderQuestion();
      }
    }

    function openSubmitModal() {
      const existingModal = doc.querySelector('.kltCourse-modal-root');
      if (existingModal) existingModal.remove();

      const modal = doc.createElement('div');
      modal.className = 'kltCourse-modal-root';
      modal.innerHTML = `
        <div class="kltCourse-modal-wrap">
          <div class="kltCourse-modal-body">确认要提交本次测验吗？</div>
          <div class="kltCourse-modal-footer">
            <button type="button" class="kltCourse-btn kltCourse-btn-primary"><span>确 认</span></button>
          </div>
        </div>
      `;
      const confirmBtn = modal.querySelector('.kltCourse-btn-primary');
      confirmBtn.addEventListener('click', () => {
        confirmBtnClicks++;
        // 模拟华为 Zie 组件：读 localStorage + 当前题，立刻清 localStorage 并异步交卷
        const localSaved = JSON.parse(win.localStorage.getItem(storageKey) || '[]');
        const map = new Map(localSaved.map((x) => [x.index, x.ans]));
        map.set(cur + 1, answers[cur]);
        const payload = Array.from(map.entries()).map(([index, ans]) => ({ index, ans }));
        win.localStorage.removeItem(storageKey);

        // Vue 异步关闭弹窗，后端 1500ms 后才返回结果页（含满分字段）
        win.setTimeout(() => { modal.remove(); }, 10);
        win.setTimeout(() => {
          submittedPayloads.push(payload);
          app.innerHTML = `<div class="quiz-result">我的得分：<span class="greenScore">30</span> <span class="score">30/30</span> 通过 <button class="retry-btn">再测一次</button></div>`;
        }, 1500);
      });
      doc.body.appendChild(modal);
    }

    function renderQuestion() {
      const q = questions[cur];
      const isGap = q.type === '填空题';
      app.innerHTML = `
        <div class="quiz-wrap">
          <div class="quiz-head">
            <span class="subject-num">第 ${q.idx}/${questions.length} 题</span>
            <button type="button" class="submit-btn">交卷</button>
          </div>
          <div class="test-content">
            <span class="type-name">${q.type}</span>
            <div class="subject-stem">${q.stem}</div>
            <div class="subject-options">
              ${isGap
                ? `<div class="gap-list"><div class="option-label-default"><input type="text" placeholder="请输入答案" value="${answers[cur]}" /></div></div>`
                : q.options.map((opt, idx) => `<div class="option-list-item"><label><input type="radio" name="q" value="${idx}" ${answers[cur] === String.fromCharCode(65 + idx) ? 'checked' : ''} /><span class="option-order-str">${String.fromCharCode(65 + idx)}</span><span class="option-content">${opt}</span></label></div>`).join('')}
            </div>
            <div class="subject-btns"><div class="subject-btn">下一题</div></div>
          </div>
        </div>
      `;
      if (isGap) {
        const inp = app.querySelector('input[type="text"]');
        inp.addEventListener('input', (e) => { answers[cur] = e.target.value; });
        inp.addEventListener('blur', (e) => { answers[cur] = e.target.value; });
      } else {
        app.querySelectorAll('.option-list-item').forEach((item, idx) => {
          item.querySelector('input').addEventListener('change', () => {
            answers[cur] = String.fromCharCode(65 + idx);
            if (autoTimer) win.clearTimeout(autoTimer);
            autoTimer = win.setTimeout(goNext, 200);
          });
        });
      }
      app.querySelector('.subject-btn').addEventListener('click', goNext);
      app.querySelector('.submit-btn').addEventListener('click', () => {
        submitBtnClicks++;
        openSubmitModal();
      });
    }

    renderQuestion();

    const bgTick = win.setInterval(() => {
      autoConfirmPollRuns++;
      if (tk.autoConfirm()) {
        autoConfirmClickedDuringSubmit = true;
      }
    }, 250);

    try {
      await tk.solveQuiz();
    } finally {
      win.clearInterval(bgTick);
    }

    assert.equal(submitBtnClicks, 1, '「交卷」按钮应只被点击 1 次');
    assert.equal(confirmBtnClicks, 1, '确认提交按钮应只被点击 1 次（不能重复触发覆盖请求）');
    assert.equal(submittedPayloads.length, 1, '应只发出 1 次交卷请求');
    assert.deepEqual(
      submittedPayloads[0],
      [
        { index: 1, ans: 'B' },
        { index: 2, ans: '32' },
        { index: 3, ans: '80' },
      ],
      '提交负载必须完整保留全部 3 题答案，不能丢前两题仅剩最后 1 题'
    );
    assert.ok(autoConfirmPollRuns >= 3, '并发轮询应至少运行数次以真实检验互斥锁');
    assert.equal(autoConfirmClickedDuringSubmit, false, '交卷提交锁期间 autoConfirm 不得触发点击');
    assert.equal(tk.state._submitting, false, '交卷结束后 _submitting 锁必须释放');
  } finally {
    cleanup();
  }
});

test('autoConfirm 对嵌套 button>span 去重、尊重冷却防抖并响应 _submitting 锁', () => {
  const { win, doc, cleanup } = loadTaokeInDom(`
    <!doctype html><html><body>
      <div class="kltCourse-modal-root">
        <button type="button" class="kltCourse-btn-primary"><span>确 认</span></button>
      </div>
    </body></html>
  `);
  try {
    const tk = win.__TAOKE;
    let btnClicks = 0;
    const btn = doc.querySelector('.kltCourse-btn-primary');
    btn.addEventListener('click', () => { btnClicks++; });

    tk.state._submitting = true;
    assert.equal(tk.autoConfirm(), false);
    assert.equal(btnClicks, 0);

    tk.state._submitting = false;
    assert.equal(tk.autoConfirm(), true);
    assert.equal(tk.autoConfirm(), false);
    assert.equal(tk.autoConfirm(), false);
    assert.equal(btnClicks, 1);

    tk.state._lastAutoConfirmAt = Date.now() - 1500;
    assert.equal(tk.autoConfirm(), true);
    assert.equal(btnClicks, 2);
  } finally {
    cleanup();
  }
});

test('readStable 校验题干防撕裂 + 500ms trailing 切题节流窗口不跳题', async () => {
  const initialKnown = {
    '第一题协议分层模型': ['OSI'],
    '第二题arp解析mac长度字节': ['6'],
    '第三题dns默认端口': ['53'],
  };
  const { win, doc, cleanup } = loadTaokeInDom(
    undefined,
    undefined,
    { taoke_known_v1: JSON.stringify(initialKnown) }
  );
  try {
    const tk = win.__TAOKE;
    const questions = [
      { idx: 1, type: '单选题', stem: '第一题：协议分层模型？', options: ['OSI', 'TCP'], answer: 'A' },
      { idx: 2, type: '填空题', stem: '第二题：ARP 解析 MAC 长度____字节。', answer: '6' },
      { idx: 3, type: '填空题', stem: '第三题：DNS 默认端口____。', answer: '53' },
    ];

    const app = doc.createElement('div');
    app.id = 'app';
    doc.body.appendChild(app);

    let cur = 0;
    const answers = ['', '', ''];
    let lastTurnTs = 0;
    let trailingTimer = null;

    function throttledNext() {
      const now = Date.now();
      const doStep = () => {
        if (cur < questions.length - 1) {
          cur++;
          renderQuestion();
        }
      };
      if (now - lastTurnTs >= 500) {
        lastTurnTs = now;
        doStep();
      } else {
        if (trailingTimer) win.clearTimeout(trailingTimer);
        trailingTimer = win.setTimeout(() => {
          lastTurnTs = Date.now();
          trailingTimer = null;
          doStep();
        }, 500 - (now - lastTurnTs));
      }
    }

    function renderQuestion() {
      const q = questions[cur];
      const isGap = q.type === '填空题';
      app.innerHTML = `
        <div class="quiz-wrap">
          <div class="quiz-head">
            <span class="subject-num">第 ${q.idx}/${questions.length} 题</span>
            <button type="button" class="submit-btn">交卷</button>
          </div>
          <div class="test-content">
            <span class="type-name">${q.type}</span>
            <div class="subject-stem"></div>
            <div class="subject-options">
              ${isGap
                ? `<div class="gap-list"><div class="option-label-default"><input type="text" placeholder="请输入答案" value="" /></div></div>`
                : q.options.map((opt, idx) => `<div class="option-list-item"><label><input type="radio" name="q" value="${idx}" /><span class="option-order-str">${String.fromCharCode(65 + idx)}</span><span class="option-content">${opt}</span></label></div>`).join('')}
            </div>
            <div class="subject-btns"><div class="subject-btn">下一题</div></div>
          </div>
        </div>
      `;
      win.setTimeout(() => {
        const stemEl = app.querySelector('.subject-stem');
        if (stemEl) stemEl.textContent = q.stem;
      }, 60);

      if (isGap) {
        const inp = app.querySelector('input[type="text"]');
        inp.addEventListener('blur', (e) => { answers[cur] = e.target.value; });
      } else {
        app.querySelectorAll('.option-list-item').forEach((item, idx) => {
          item.querySelector('input').addEventListener('change', () => {
            answers[cur] = String.fromCharCode(65 + idx);
            win.setTimeout(throttledNext, 180);
          });
        });
      }
      app.querySelector('.subject-btn').addEventListener('click', throttledNext);
      app.querySelector('.submit-btn').addEventListener('click', () => {
        if (trailingTimer) { win.clearTimeout(trailingTimer); trailingTimer = null; }
        app.innerHTML = '<div class="quiz-result">我的得分：<span class="greenScore">30</span> <span class="score">30/30</span> 通过 <button>再测一次</button></div>';
      });
    }

    renderQuestion();
    await tk.solveQuiz();

    assert.deepEqual(answers, ['A', '6', '53'], '第 2 题不应被 500ms throttle trailing 跳过，三题须全部作答正确');
  } finally {
    cleanup();
  }
});

test('随堂测验：AI 请求失败时不蒙 A 留空，全部留空时中止防交白卷', async () => {
  const initialKnown = {
    '第一题正常命中': ['选项二'],
  };
  const { win, doc, cleanup } = loadTaokeInDom(
    undefined,
    undefined,
    { taoke_known_v1: JSON.stringify(initialKnown) }
  );
  try {
    const tk = win.__TAOKE;
    const questions = [
      { idx: 1, type: '单选题', stem: '第一题正常命中？', options: ['选项一', '选项二'] },
      { idx: 2, type: '单选题', stem: '第二题无配置AI失败？', options: ['干扰项A', '干扰项B'] },
    ];
    const app = doc.createElement('div');
    app.id = 'app';
    doc.body.appendChild(app);

    let cur = 0;
    const answers = ['', ''];
    let submitClicks = 0;

    function renderQ() {
      const q = questions[cur];
      app.innerHTML = `
        <div class="quiz-wrap">
          <div class="quiz-head">
            <span class="subject-num">第 ${q.idx}/${questions.length} 题</span>
            <button type="button" class="submit-btn">交卷</button>
          </div>
          <div class="test-content">
            <span class="type-name">${q.type}</span>
            <div class="subject-stem">${q.stem}</div>
            <div class="subject-options">
              ${q.options.map((opt, idx) => `<div class="option-list-item"><label><input type="radio" name="q" value="${idx}" ${answers[cur] === String.fromCharCode(65 + idx) ? 'checked' : ''} /><span class="option-order-str">${String.fromCharCode(65 + idx)}</span><span class="option-content">${opt}</span></label></div>`).join('')}
            </div>
            <div class="subject-btns"><div class="subject-btn">下一题</div></div>
          </div>
        </div>
      `;
      app.querySelectorAll('.option-list-item').forEach((item, idx) => {
        item.querySelector('input').addEventListener('change', () => {
          answers[cur] = String.fromCharCode(65 + idx);
        });
      });
      app.querySelector('.subject-btn').addEventListener('click', () => {
        if (cur < questions.length - 1) { cur++; renderQ(); }
      });
      app.querySelector('.submit-btn').addEventListener('click', () => {
        submitClicks++;
        app.innerHTML = '<div class="quiz-result">我的得分：<span class="greenScore">20</span> <span class="score">20/20</span> 通过 <button>再测一次</button></div>';
      });
    }

    // 场景 A：第1题命中 B，第2题 AI 失败 → 第2题必须留空 ''
    renderQ();
    await tk.solveQuiz();
    assert.deepEqual(answers, ['B', ''], '第2题 AI 失败后不得蒙 A，必须留空');
    assert.equal(submitClicks, 1, '有部分题目已答时允许正常交卷');

    // 场景 B：全部题均失败留空 → 0 题有答案，不得点击交卷（防交白卷）
    cur = 0;
    submitClicks = 0;
    answers[0] = '';
    answers[1] = '';
    questions[0].stem = '未知题一？';
    renderQ();
    await tk.solveQuiz();
    assert.deepEqual(answers, ['', ''], '全部 AI 失败时不得选中任何选项');
    assert.equal(submitClicks, 0, '全部留空时必须触发防交白卷保护，不得点交卷');
    assert.match(tk.state.note, /防交白卷/, '应给出防交白卷拦截提示');
  } finally {
    cleanup();
  }
});

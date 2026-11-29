import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT_PATH = path.resolve(__dirname, '..', 'taoke.user.js');
const SCRIPT_CODE = fs.readFileSync(SCRIPT_PATH, 'utf8');

function loadTaokeExamDom(initialGm = {}) {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    url: 'https://talent.shixizhi.huawei.com/iexam/123456/examContent?examId=100&examResultId=200&sxz-lang=zh_CN',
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

  function isDisplayed(el) {
    let cur = el;
    while (cur && cur.nodeType === 1) {
      const style = win.getComputedStyle(cur);
      if (style.display === 'none' || style.visibility === 'hidden' || cur.hidden) return false;
      cur = cur.parentElement;
    }
    return el.isConnected;
  }

  Object.defineProperty(win.HTMLElement.prototype, 'offsetParent', {
    configurable: true,
    get() {
      return isDisplayed(this) ? (this.parentElement || doc.body) : null;
    },
  });
  if (!Object.getOwnPropertyDescriptor(win.HTMLElement.prototype, 'innerText')) {
    Object.defineProperty(win.HTMLElement.prototype, 'innerText', {
      configurable: true,
      get() { return this.textContent || ''; },
      set(v) { this.textContent = v; },
    });
  }
  win.HTMLElement.prototype.getBoundingClientRect = function getBoundingClientRect() {
    if (!isDisplayed(this)) return { width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0 };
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

function createHuaweiExamController(win, doc, questions, startIdx = 0) {
  const root = doc.createElement('div');
  root.id = 'exam-app';
  doc.body.appendChild(root);

  let cur = startIdx;
  let lastTurnAt = 0;
  let trailingTimer = null;
  let submitted = false;
  let submitClicks = 0;
  let confirmClicks = 0;

  // 记录作答状态及是否真正触发过 blur 落盘事件
  const state = questions.map((q) => ({
    values: q.type === '填空题' ? Array(q.blanks || 1).fill('') : [],
    selected: '',
    answered: !!q.presetGreen,
    blurCount: 0,
  }));

  // 先挂载预设值（若有）
  questions.forEach((q, idx) => {
    if (q.presetValues) state[idx].values = [...q.presetValues];
    if (q.presetSelected) state[idx].selected = q.presetSelected;
  });

  function answeredCount() {
    return state.filter((s) => s.answered).length;
  }

  function throttledGoto(nextIdx) {
    const now = Date.now();
    const go = () => {
      if (nextIdx >= 0 && nextIdx < questions.length) {
        cur = nextIdx;
        render();
      }
    };
    if (now - lastTurnAt >= 500) {
      lastTurnAt = now;
      go();
    } else {
      if (trailingTimer) win.clearTimeout(trailingTimer);
      trailingTimer = win.setTimeout(() => {
        lastTurnAt = Date.now();
        trailingTimer = null;
        go();
      }, 500 - (now - lastTurnAt));
    }
  }

  function openConfirmModal() {
    const old = doc.querySelector('.exam-ant-modal');
    if (old) old.remove();
    const modal = doc.createElement('div');
    modal.className = 'ant-modal exam-ant-modal';
    modal.innerHTML = `
      <div class="ant-modal-content">
        <div class="ant-modal-body">确认交卷吗？(已答${answeredCount()}/${questions.length})</div>
        <div class="ant-modal-footer">
          <button type="button" class="ant-btn">取消</button>
          <button type="button" class="ant-btn ant-btn-primary">确 认</button>
        </div>
      </div>
    `;
    modal.querySelector('.ant-btn-primary').addEventListener('click', () => {
      confirmClicks++;
      submitted = true;
      modal.remove();
      win.setTimeout(() => {
        root.innerHTML = '<div class="exam-result">考试结果：本次得分 100 已交卷</div>';
      }, 80);
    });
    doc.body.appendChild(modal);
  }

  function render() {
    if (submitted) return;
    const q = questions[cur];
    const st = state[cur];
    const isGap = q.type === '填空题';

    root.innerHTML = `
      <div class="exam-page">
        <div class="right-info-status">
          <span>已答：${answeredCount()}/${questions.length}</span>
          <span>剩余时间：00:45:00</span>
          <div class="hand-exams-btn">交卷</div>
        </div>
        <div class="left-list">
          <div class="left-list-detail">
            <div class="lift-list-items">
              <ul>
                ${questions.map((item, idx) => `
                  <li class="${idx === cur ? 'active' : ''}" data-qidx="${idx}">
                    <a href=""><span data-card="${idx}">第${idx + 1}题 （${item.score || 1} 分） </span><i class="${state[idx].answered ? 'green' : ''}"></i></a>
                  </li>
                `).join('')}
              </ul>
            </div>
          </div>
        </div>
        <div class="right-subjects-content">
          <div class="exam-watermark">
            <div class="right-subjects-inner">
              <div class="ks-title">
                <span><span class="type-name">${q.type}</span> 第${cur + 1}/${questions.length}题</span>
                <span class="fr">尝试键盘方向键，切换上下题吧</span>
              </div>
              <div class="right-main">
                <div class="subtitle">
                  <p class="subtitle_index">${cur + 1}、</p>
                  <div class="main-title"><div class="content">${q.stem}</div></div>
                </div>
                ${isGap ? `
                  <div id="fill-blanks-label">
                    ${st.values.map((val, bIdx) => `
                      <div class="option-label-default">
                        <span class="exam-ant-input-affix-wrapper exam-ant-input-affix-wrapper-sm">
                          <span class="exam-ant-input-prefix"><span class="prefix-icon">${bIdx + 1}</span></span>
                          <input type="text" class="exam-ant-input exam-ant-input-sm" placeholder="" maxlength="200" value="${val}" />
                        </span>
                      </div>
                    `).join('')}
                  </div>
                ` : `
                  <div class="option-list">
                    ${q.options.map((opt, oIdx) => {
                      const letter = String.fromCharCode(65 + oIdx);
                      const checked = st.selected === letter;
                      return `<div class="option-list-item ${checked ? 'checked' : ''}"><label><input type="radio" name="exam_q" ${checked ? 'checked' : ''} /><span class="option-order-str">${letter}</span><span class="option-content">${opt}</span></label></div>`;
                    }).join('')}
                  </div>
                `}
                <div class="subject-btns">
                  ${cur > 0 ? '<div class="subject-btn prv">上一题</div>' : ''}
                  ${cur < questions.length - 1 ? '<div class="subject-btn next">下一题</div>' : ''}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;

    root.querySelectorAll('.lift-list-items li').forEach((li) => {
      const a = li.querySelector('a');
      if (a) a.addEventListener('click', (e) => e.preventDefault());
      li.addEventListener('click', () => {
        const target = +li.getAttribute('data-qidx');
        cur = target;
        render();
      });
    });

    if (isGap) {
      root.querySelectorAll('#fill-blanks-label input.exam-ant-input').forEach((inp, bIdx) => {
        inp.addEventListener('input', (e) => {
          st.values[bIdx] = e.target.value;
        });
        inp.addEventListener('blur', (e) => {
          st.values[bIdx] = e.target.value;
          st.blurCount++;
          st.answered = st.values.some((v) => v.trim().length > 0);
          // 同步更新左侧圆点与顶部计数（不重绘右侧输入框）
          const liIcon = root.querySelector(`.lift-list-items li[data-qidx="${cur}"] i`);
          if (liIcon) liIcon.className = st.answered ? 'green' : '';
          const statusSpan = root.querySelector('.right-info-status span');
          if (statusSpan) statusSpan.textContent = `已答：${answeredCount()}/${questions.length}`;
        });
      });
    } else {
      root.querySelectorAll('.option-list-item').forEach((item, oIdx) => {
        item.querySelector('input').addEventListener('change', () => {
          st.selected = String.fromCharCode(65 + oIdx);
          st.answered = true;
          render();
        });
      });
    }

    const nextBtn = root.querySelector('.subject-btn.next');
    if (nextBtn) nextBtn.addEventListener('click', () => throttledGoto(cur + 1));

    root.querySelector('.hand-exams-btn').addEventListener('click', () => {
      submitClicks++;
      openConfirmModal();
    });
  }

  render();

  return {
    getState: () => state,
    getCounts: () => ({ submitClicks, confirmClicks, submitted, answered: answeredCount() }),
    clearTimers: () => { if (trailingTimer) { win.clearTimeout(trailingTimer); trailingTimer = null; } },
  };
}

test('结课测试：支持无 placeholder 填空题(#fill-blanks-label/.right-subjects-content)识别、多空填写、blur 落盘与 .lift-list-items 答题卡校验', async () => {
  const initialKnown = {
    '以下哪项属于网络层协议': ['IP'],
    'imasternce是华为集管理控制分析和ai智能功能于一体的与智能化平台': ['网络自动化'],
    'tcpip四层模型包含网络接口层网际层和': ['传输层', '应用层'],
  };
  const { win, doc, cleanup } = loadTaokeExamDom({
    taoke_known_v1: JSON.stringify(initialKnown),
  });
  let ctrl = null;
  try {
    const tk = win.__TAOKE;
    const questions = [
      { type: '单选题', stem: '以下哪项属于网络层协议？（单选题）', options: ['TCP', 'IP', 'HTTP'], score: 3 },
      { type: '填空题', stem: 'iMaster NCE是华为集管理、控制、分析和AI智能功能于一体的___与智能化平台。（填空题）', blanks: 1, score: 1 },
      { type: '填空题', stem: 'TCP/IP四层模型包含网络接口层、网际层、___和___。（填空题）', blanks: 2, score: 1 },
    ];
    ctrl = createHuaweiExamController(win, doc, questions);

    // 验证禁用状态不会被 findGapInputs 误收集，且作答状态能找到 #fill-blanks-label 空 placeholder 输入框
    const firstInputCheck = doc.querySelectorAll('#fill-blanks-label input');
    assert.equal(firstInputCheck.length, 0);

    tk.state.running = true;
    // 跳过 10 分钟最短作答墙钟等待（测试专用加速）
    tk.state.examStartMs = Date.now() - 650 * 1000;
    tk.state.examTotalSec = 3600;

    await tk.solveExam();

    const st = ctrl.getState();
    const counts = ctrl.getCounts();
    assert.equal(st[0].selected, 'B', '第1题单选题应选中 B');
    assert.deepEqual(st[1].values, ['网络自动化'], '第2题单空填空题必须填入正确答案');
    assert.ok(st[1].blurCount >= 1, '第2题填空后必须触发原生 blur 完成平台 fillBlanksInputChange');
    assert.deepEqual(st[2].values, ['传输层', '应用层'], '第3题双空填空题两空必须依次填入');
    assert.ok(st[2].blurCount >= 2, '第3题双空填空后两空均须触发 blur 落盘');
    assert.equal(counts.answered, 3, '全部 3 题必须在平台计入已答');
    assert.equal(counts.submitClicks, 1, '交卷应只点击 1 次');
    assert.equal(counts.confirmClicks, 1, '确认弹窗应只点击 1 次');
    assert.equal(counts.submitted, true, '考试最终应成功交卷');
  } finally {
    if (ctrl) ctrl.clearTimers();
    cleanup();
  }
});

test('结课测试：从当前题进入后，答题卡 .lift-list-items 跳补漏答的填空题且跳过已填填空题，并忽略 disabled 输入框', async () => {
  const initialKnown = {
    '以下哪项属于传输层协议': ['TCP'],
    'dns默认端口号为': ['53'],
    'http默认端口号为': ['80'],
  };
  const { win, doc, cleanup } = loadTaokeExamDom({
    taoke_known_v1: JSON.stringify(initialKnown),
  });
  let ctrl = null;
  try {
    const tk = win.__TAOKE;
    // 模拟已做过第1题(已绿点)、第2题漏答填空(待答题卡跳补)、第3题已有填写内容(从第3题起跑直接触发答题卡跳回第2题补全)
    const questions = [
      { type: '单选题', stem: '以下哪项属于传输层协议？', options: ['TCP', 'ARP'], score: 3, presetSelected: 'A', presetGreen: true },
      { type: '填空题', stem: 'DNS 默认端口号为___。', blanks: 1, score: 1, presetValues: [''], presetGreen: false },
      { type: '填空题', stem: 'HTTP 默认端口号为___。', blanks: 1, score: 1, presetValues: ['80'], presetGreen: true },
    ];
    ctrl = createHuaweiExamController(win, doc, questions, 2);

    // 验证外层附加一个 disabled 的填空预览输入框不会被当成有效填框（例如复盘只读态）
    const disabledPreview = doc.createElement('div');
    disabledPreview.id = 'fill-blanks-label';
    disabledPreview.innerHTML = '<div class="option-label-default"><input type="text" disabled="" value="" /></div>';
    doc.body.appendChild(disabledPreview);
    const probe = tk.readQuestion();
    assert.equal(probe.gapInputs.length, 1, '应仅识别当前第3题启用中的填空框，并排除 disabled 预览框');
    disabledPreview.remove();

    tk.state.running = true;
    tk.state.examStartMs = Date.now() - 650 * 1000;
    tk.state.examTotalSec = 3600;

    await tk.solveExam();

    const st = ctrl.getState();
    const counts = ctrl.getCounts();
    assert.equal(st[0].selected, 'A', '第1题应保持 A');
    assert.deepEqual(st[1].values, ['53'], '第2题漏答填空题应通过答题卡补全填入 53');
    assert.ok(st[1].blurCount >= 1, '第2题补全须触发 blur');
    assert.deepEqual(st[2].values, ['80'], '第3题已有填写内容应保留不被清空');
    assert.equal(counts.submitted, true, '补齐后应成功交卷');
  } finally {
    if (ctrl) ctrl.clearTimers();
    cleanup();
  }
});

test('结课测试：AI 请求失败时不蒙 A 直接留空，且因存在留空题暂不自动交卷以方便人工补答', async () => {
  const initialKnown = {
    '以下哪项属于网络层协议': ['IP'],
    'http默认端口号为': ['80'],
  };
  const cfg = {
    provider: 'custom',
    baseURL: 'https://mock-ai.invalid/v1',
    model: 'mock-model',
    keys: { custom: 'sk-test-123' },
  };
  const { win, doc, cleanup } = loadTaokeExamDom({
    taoke_known_v1: JSON.stringify(initialKnown),
    taoke_cfg_v2: JSON.stringify(cfg),
  });
  let ctrl = null;
  try {
    let aiRequestCount = 0;
    const logs = [];
    const origLog = win.console.log.bind(win.console);
    win.console.log = (...a) => { logs.push(a.join(' ')); return origLog(...a); };

    // 模拟 AI 接口返回 429 限流错误
    win.GM_xmlhttpRequest = (opts) => {
      aiRequestCount++;
      win.setTimeout(() => {
        opts.onload && opts.onload({
          status: 429,
          responseText: JSON.stringify({ error: { message: 'Rate limit exceeded', code: 429 } }),
        });
      }, 10);
    };
    const tk = win.__TAOKE;
    const questions = [
      { type: '单选题', stem: '以下哪项属于网络层协议？', options: ['TCP', 'IP'], score: 3 },
      { type: '单选题', stem: 'OSPF 协议默认管理距离是？', options: ['10', '110', '120'], score: 3 },
      { type: '填空题', stem: 'HTTP 默认端口号为___。', blanks: 1, score: 1 },
    ];
    ctrl = createHuaweiExamController(win, doc, questions);

    tk.state.running = true;
    tk.state.examStartMs = Date.now() - 650 * 1000;
    tk.state.examTotalSec = 3600;

    await tk.solveExam();

    const st = ctrl.getState();
    const counts = ctrl.getCounts();
    assert.equal(aiRequestCount, 2, '第2题做题时应仅请求2次(初次1+重试1)，交卷前补答不再重复重试');
    assert.ok(logs.some((l) => /AI 重试中\(1\/1:/.test(l)), '重试时应显式通过状态栏与日志告知正在重试(1/1)');
    assert.equal(st[0].selected, 'B', '第1题题库命中应选 B');
    assert.equal(st[1].selected, '', '第2题 AI 请求失败不得兜底选 A，必须留空');
    assert.equal(st[1].answered, false, '第2题留空不得标记为已答');
    assert.deepEqual(st[2].values, ['80'], '第3题填空题应正常填入 80');
    assert.equal(counts.submitClicks, 0, '仍有留空未答题且时间充裕时不得自动点击交卷');
    assert.equal(counts.submitted, false, '存在留空题时应停在答题页等待人工核对补答');
    assert.equal(tk.state.running, false, '应主动停止引擎交由用户查看补答');
    assert.match(tk.state.note, /留空/, '状态栏提示应明确说明存在留空题');
    assert.match(tk.state.note, /第2题/, '状态栏提示应标出具体留空题号');
  } finally {
    if (ctrl) ctrl.clearTimers();
    cleanup();
  }
});

test('结课测试：customExtraBody 透传、max_tokens 2048/4096 提档、空/截断触发单次显式重试与 <think> 清洗', async () => {
  const cfg = {
    provider: 'custom',
    baseURL: 'https://openrouter.ai/api/v1',
    model: 'openrouter/free',
    customExtraBody: '{"reasoning":{"effort":"none"}}',
    keys: { custom: 'sk-test-or' },
  };
  const { win, doc, cleanup } = loadTaokeExamDom({
    taoke_cfg_v2: JSON.stringify(cfg),
  });
  let ctrl = null;
  try {
    const tk = win.__TAOKE;
    const reqBodies = [];
    const logs = [];
    const origLog = win.console.log.bind(win.console);
    win.console.log = (...a) => { logs.push(a.join(' ')); return origLog(...a); };

    let callSeq = 0;
    win.GM_xmlhttpRequest = (opts) => {
      callSeq++;
      const body = JSON.parse(opts.data);
      reqBodies.push(body);
      // 第3题前动态验证用户在 customExtraBody 手写 max_tokens 时优先生效
      if (callSeq === 4) {
        assert.equal(body.max_tokens, 2048);
      }
      win.setTimeout(() => {
        if (callSeq === 1) {
          // 第1题第1次：模拟思考耗尽 max_tokens=2048 截断且 content=null
          opts.onload({
            status: 200,
            responseText: JSON.stringify({
              id: 'gen-1',
              choices: [{ finish_reason: 'length', message: { role: 'assistant', content: null, reasoning: 'thinking...' } }],
            }),
          });
        } else if (callSeq === 2) {
          // 第1题重试：携带 <think> 块及答案标签，测试是否剥离 <think> 且不误抓字母 A
          opts.onload({
            status: 200,
            responseText: JSON.stringify({
              choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '<think>A是错的，应该选B</think>\n答案: B' } }],
            }),
          });
        } else if (callSeq === 3) {
          // 第2题第1次：返回无合法字母的废话（验证非抛错类解析失败也能触发 1 次显式重试）
          opts.onload({
            status: 200,
            responseText: JSON.stringify({
              choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '抱歉我无法确定这道题。' } }],
            }),
          });
        } else if (callSeq === 4) {
          // 第2题重试：正常返回选项 A
          tk.cfg.customExtraBody = '{"reasoning":{"effort":"none"},"max_tokens":1500}';
          opts.onload({
            status: 200,
            responseText: JSON.stringify({
              choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'A' } }],
            }),
          });
        } else {
          // 第3题：带未闭合/完整 <think> 的填空答复
          opts.onload({
            status: 200,
            responseText: JSON.stringify({
              choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '<think>HTTP默认80端口</think>\n答案: 80' } }],
            }),
          });
        }
      }, 10);
    };

    const questions = [
      { type: '单选题', stem: '网络层核心协议是？', options: ['TCP', 'IP'], score: 3 },
      { type: '单选题', stem: '传输层可靠协议是？', options: ['TCP', 'UDP'], score: 3 },
      { type: '填空题', stem: 'HTTP 端口为___。', blanks: 1, score: 1 },
    ];
    ctrl = createHuaweiExamController(win, doc, questions);

    tk.state.running = true;
    tk.state.examStartMs = Date.now() - 650 * 1000;
    tk.state.examTotalSec = 3600;

    await tk.solveExam();

    const st = ctrl.getState();
    const counts = ctrl.getCounts();
    assert.equal(reqBodies.length, 5, '3题共计发出5次请求(第1题2次、第2题2次、第3题1次)');
    assert.deepEqual(reqBodies[0].reasoning, { effort: 'none' }, 'customExtraBody 字段必须透传进请求体');
    assert.equal(reqBodies[0].max_tokens, 2048, '关闭状态默认 max_tokens 应为 2048');
    assert.equal(reqBodies[1].max_tokens, 4096, '发生 length 截断重试时应自动提档至 4096');
    assert.equal(reqBodies[4].max_tokens, 1500, '用户自定义 max_tokens 时必须尊重覆盖值');
    assert.ok(logs.some((l) => /AI 重试中\(1\/1: 思考耗尽Token截断\)/.test(l)), '截断重试应显式告知原因');
    assert.ok(logs.some((l) => /AI 重试中\(1\/1: 未提取到有效选项\)/.test(l)), '解析不到有效选项时也应显式触发 1 次重试');
    assert.equal(st[0].selected, 'B', '剥离 <think> 排除干扰字母 A 后应准确选中 B');
    assert.equal(st[1].selected, 'A', '第2题重试成功后应准确选中 A');
    assert.deepEqual(st[2].values, ['80'], '第3题应剥离 <think> 和答案标签填入 80');
    assert.equal(counts.submitted, true, '3题全对后应成功交卷');
    // 第1题重试时不得往 convo 插入两条相同 user 题目
    const userMsgs = tk.state.convo.filter((m) => m.role === 'user');
    assert.equal(userMsgs.length, 3, '每题只应向对话历史推入 1 次 user 问题，重试不得重复推入');
  } finally {
    if (ctrl) ctrl.clearTimers();
    cleanup();
  }
});

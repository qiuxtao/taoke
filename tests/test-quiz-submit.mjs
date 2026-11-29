import { JSDOM } from 'jsdom';
import test from 'node:test';
import assert from 'node:assert';
import fs from 'fs';

test('随堂测验忽略有bug的平台“已答 X/Y”计数直接交卷测试', async () => {
  const dom = new JSDOM(`<!DOCTYPE html><html><body>
    <div class="tree-node-content is-current">随堂测验</div>
    <div class="test-content">
      <div class="header-bar">已答: <span id="ans-cnt">0/2</span> <span id="q-prog">第1/2题</span></div>
      <div class="q-area">
        <div class="type-name">单选题</div>
        <div class="stem">1、以下哪个协议工作在网络层？</div>
        <div class="options" id="opts">
          <div class="option-list-item"><label class="option-list"><span class="option-order-str">A</span><span class="option-content">HTTP</span></label></div>
          <div class="option-list-item"><label class="option-list"><span class="option-order-str">B</span><span class="option-content">IP</span></label></div>
        </div>
        <div class="gaps" id="gaps" style="display:none;">
          <input id="gap-in" placeholder="请输入答案" />
        </div>
      </div>
      <div class="actions">
        <button class="subject-btn" id="prev-btn">上一题</button>
        <button class="subject-btn" id="next-btn">下一题</button>
        <button class="submit-btn" id="submit-btn">交卷</button>
      </div>
    </div>
    <div id="modal-slot"></div>
    <div id="score-slot"></div>
  </body></html>`, {
    url: 'https://talent.shixizhi.huawei.com/course/quiz-test',
    runScripts: 'dangerously',
  });

  try {
    const doc = dom.window.document;
    // polyfill innerText（遵循 display:none 不可见行为）
    Object.defineProperty(dom.window.HTMLElement.prototype, 'innerText', {
      configurable: true,
      get() {
        const walk = (node) => {
          if (node.nodeType === 3) return node.nodeValue || '';
          if (node.nodeType === 1) {
            if (node.style && node.style.display === 'none') return '';
            let out = '';
            for (const ch of node.childNodes) out += walk(ch);
            return out + (node.tagName === 'DIV' || node.tagName === 'P' ? '\n' : '');
          }
          return '';
        };
        return walk(this);
      },
    });

    const setVis = (el, show = true) => {
      Object.defineProperty(el, 'offsetParent', {
        get: () => (show ? doc.body : null),
        configurable: true,
      });
    };
    ['.type-name', '#prev-btn', '#next-btn', '#submit-btn', '.test-content'].forEach((s) => {
      const el = doc.querySelector(s);
      if (el) setVis(el, true);
    });
    doc.querySelectorAll('.option-list-item, .option-list').forEach((el) => setVis(el, true));

    let prevClicks = 0;
    let submitClicks = 0;
    let confirmClicks = 0;
    let gapModelVal = '';
    const gapEvents = [];

    const gapIn = doc.getElementById('gap-in');
    gapIn._valueTracker = {
      _val: '',
      getValue() { return this._val; },
      setValue(v) { this._val = v; },
    };
    gapIn.addEventListener('input', (e) => {
      gapEvents.push(e.constructor.name);
    });
    gapIn.addEventListener('change', () => { gapEvents.push('change'); });
    gapIn.addEventListener('blur', () => {
      gapEvents.push('blur');
      // 模拟华为填空题依赖 input @blur 事件才把输入框的值同步进客户端答题模型
      gapModelVal = gapIn.value;
    });

    doc.getElementById('prev-btn').addEventListener('click', () => { prevClicks++; });
    doc.getElementById('next-btn').addEventListener('click', () => {
      doc.getElementById('q-prog').textContent = '第2/2题';
      doc.querySelector('.type-name').textContent = '填空题';
      doc.querySelector('.stem').textContent = '2、默认网关的英文是____';
      doc.getElementById('opts').style.display = 'none';
      doc.querySelectorAll('.option-list-item, .option-list').forEach((el) => setVis(el, false));
      doc.getElementById('gaps').style.display = 'block';
      setVis(doc.getElementById('gap-in'), true);
      // 故意保持 ans-cnt 为 0/2 模拟华为平台计分显示 bug
    });

    doc.querySelectorAll('.option-list-item').forEach((it) => {
      it.querySelector('label').addEventListener('click', () => {
        it.classList.add('checked');
      });
    });

    doc.getElementById('submit-btn').addEventListener('click', () => {
      submitClicks++;
      doc.getElementById('modal-slot').innerHTML = `
        <div class="kltCourse-modal-root">
          <div>确认要提交吗？</div>
          <button class="kltCourse-btn-primary" id="confirm-ok">确认</button>
        </div>`;
      const okBtn = doc.getElementById('confirm-ok');
      setVis(okBtn, true);
      okBtn.addEventListener('click', () => {
        confirmClicks++;
        doc.getElementById('modal-slot').innerHTML = '';
        doc.getElementById('score-slot').innerHTML = `
          <div id="score-box">
            <div class="score">20 / 20</div>
            <div class="greenScore">20</div>
            <div>已通过 · 我的得分 20</div>
            <button class="start-test">再测一次</button>
          </div>`;
      });
    });

    const stored = {
      taoke_cfg_v2: JSON.stringify({ baseURL: 'https://api.example.com', keys: { custom: 'sk-test' }, model: 'test-model' }),
    };
    let aiCalls = 0;
    const mockGM = {
      GM_getValue: (k, def) => (k in stored ? stored[k] : def),
      GM_setValue: (k, v) => { stored[k] = v; },
      GM_deleteValue: (k) => { delete stored[k]; },
      GM_addStyle: () => {},
      GM_registerMenuCommand: () => {},
      GM_xmlhttpRequest: (opts) => {
        aiCalls++;
        const reply = aiCalls === 1 ? 'B' : 'gateway';
        setTimeout(() => {
          opts.onload({
            status: 200,
            responseText: JSON.stringify({ choices: [{ message: { content: reply } }] }),
          });
        }, 20);
        return { abort: () => {} };
      },
    };
    Object.assign(dom.window, mockGM);
    Object.assign(global, mockGM);

    const code = fs.readFileSync('d:/Repositories/taoke/taoke.user.js', 'utf8');
    dom.window.eval(code);
    await new Promise((r) => setTimeout(r, 80));

    await dom.window.__TAOKE.solveQuiz();

    assert.strictEqual(doc.getElementById('gap-in').value, 'gateway', '填空题第2题应准确填上答案');
    assert.strictEqual(gapModelVal, 'gateway', '填空题答案必须同步进前端框架状态模型');
    assert.ok(gapEvents.includes('change') && gapEvents.includes('blur'), '应完整派发 change 与 blur 事件保存填空值');
    assert.strictEqual(prevClicks, 0, '绝不应因平台已答显示0/2触发回退「上一题」循环');
    assert.strictEqual(submitClicks, 1, '全部答完直接点击1次交卷');
    assert.strictEqual(confirmClicks, 1, '自动点确认弹窗完成交卷');
  } finally {
    if (dom.window.__TAOKE && dom.window.__TAOKE.stop) dom.window.__TAOKE.stop();
    dom.window.close();
  }
});

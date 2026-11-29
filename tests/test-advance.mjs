import { JSDOM } from 'jsdom';
import test from 'node:test';
import assert from 'node:assert';
import fs from 'fs';

function createAdvanceEnv(html) {
  const dom = new JSDOM(html, {
    url: 'https://talent.shixizhi.huawei.com/course/advance-test',
    runScripts: 'dangerously',
  });
  const mockGM = {
    GM_getValue: (k, def) => def,
    GM_setValue: () => {},
    GM_deleteValue: () => {},
    GM_addStyle: () => {},
    GM_registerMenuCommand: () => {},
    GM_xmlhttpRequest: () => {},
  };
  Object.assign(dom.window, mockGM);
  Object.assign(global, mockGM);

  const code = fs.readFileSync('d:/Repositories/taoke/taoke.user.js', 'utf8');
  dom.window.eval(code);
  return dom;
}

test('clickReal 与 advance 推进引擎单次触发防连跳下下讲测试', async () => {
  // 场景 1：仅靠平台原生「下一讲」按钮推进（按钮内含 <span>下一讲</span>）
  const dom1 = createAdvanceEnv(`<!DOCTYPE html><html><body>
    <div class="header-title">1.1 第一讲</div>
    <div class="footer-btns">
      <button class="next-btn"><span>下一讲</span></button>
    </div>
  </body></html>`);
  await new Promise((r) => setTimeout(r, 80));

  const doc1 = dom1.window.document;
  const lessons = ['1.1 第一讲', '1.2 第二讲', '1.3 第三讲'];
  let idx = 0;
  let btnClicks = 0;

  const nextBtn = doc1.querySelector('.next-btn');
  Object.defineProperty(nextBtn, 'offsetParent', { get: () => doc1.body });
  Object.defineProperty(nextBtn.querySelector('span'), 'offsetParent', { get: () => doc1.body });
  nextBtn.addEventListener('click', () => {
    btnClicks++;
    if (idx + 1 < lessons.length) {
      idx++;
      doc1.querySelector('.header-title').textContent = lessons[idx];
    }
  });

  // 直接验证 clickReal 对按钮只触发唯一一次 click
  dom1.window.__TAOKE.clickReal(nextBtn);
  assert.strictEqual(btnClicks, 1, 'clickReal 对按钮必须仅触发 1 次 click');
  assert.strictEqual(idx, 1, '第 1 次点击进入 1.2 第二讲');

  // 重置状态后测试 advance()
  idx = 0;
  btnClicks = 0;
  doc1.querySelector('.header-title').textContent = lessons[0];
  await dom1.window.__TAOKE.next();
  assert.strictEqual(btnClicks, 1, 'advance 兜底点击平台下一讲按钮时绝不连点');
  assert.strictEqual(idx, 1, '只切到下一讲（1.2），绝不连跳到下下讲（1.3）');

  // 短时间防连跳冷却锁
  const secondRet = await dom1.window.__TAOKE.next();
  assert.strictEqual(secondRet, false, '2秒冷却期内连续调用 next 应拦截');
  assert.strictEqual(idx, 1, '依然保持在 1.2 第二讲');
  dom1.window.close();

  // 场景 2：完整目录树（包含易误判的 unfinished 类名），只精确进入下一讲且不点两遍
  const dom2 = createAdvanceEnv(`<!DOCTYPE html><html><body>
    <div class="catalog-tree">
      <div class="tree-node-content is-current" id="n1">
        <span class="header-icon"><svg><use xlink:href="#icon-catalog-video"></use></svg></span>
        <span class="tree-node-text">1.1 第一讲</span>
      </div>
      <div class="tree-node-content unfinished" id="n2">
        <span class="header-icon"><svg><use xlink:href="#icon-catalog-video"></use></svg></span>
        <span class="tree-node-text">1.2 第二讲</span>
      </div>
      <div class="tree-node-content" id="n3">
        <span class="header-icon"><svg><use xlink:href="#icon-catalog-video"></use></svg></span>
        <span class="tree-node-text">1.3 第三讲</span>
      </div>
    </div>
    <button class="next-btn">下一讲</button>
  </body></html>`);
  await new Promise((r) => setTimeout(r, 80));

  const doc2 = dom2.window.document;
  const n1 = doc2.getElementById('n1');
  const n2 = doc2.getElementById('n2');
  const n3 = doc2.getElementById('n3');
  const platBtn = doc2.querySelector('.next-btn');
  Object.defineProperty(platBtn, 'offsetParent', { get: () => doc2.body });

  let platClick = 0;
  platBtn.addEventListener('click', () => { platClick++; });
  n2.addEventListener('click', () => {
    n1.classList.remove('is-current');
    n2.classList.add('is-current');
  });
  n3.addEventListener('click', () => {
    n2.classList.remove('is-current');
    n3.classList.add('is-current');
  });

  await dom2.window.__TAOKE.next();
  assert.strictEqual(dom2.window.__TAOKE.currentNodeText(), '1.2 第二讲', '目录树未完成（含 unfinished）小节不被误跳过，准确切到下一讲 1.2');
  assert.strictEqual(platClick, 0, '目录树已成功切到 1.2 时，绝不再叠加点击平台下一讲按钮导致切到 1.3');
  dom2.window.close();
});

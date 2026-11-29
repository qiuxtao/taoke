import { JSDOM } from 'jsdom';
import test from 'node:test';
import assert from 'node:assert';

test('课件查看器 toRight3 末页直达与页面信息识别测试', () => {
  const dom = new JSDOM(`
    <!DOCTYPE html>
    <html>
      <body>
        <div class="footer-container">
          <div class="footer-btn to-left">
            <img class="footer-icon" src="/edm3client/static/assets/img/toLeft3.svg">
          </div>
          <div class="footer-page">
            <input type="text" class="page-input" value="1">
            <span> / 45</span>
          </div>
          <div class="footer-btn to-right-next">
            <img class="footer-icon" src="/edm3client/static/assets/img/toRight.svg">
          </div>
          <div class="footer-btn to-right-last">
            <img data-v-b5e0f2e8="" class="footer-icon" src="/edm3client/static/assets/img/toRight3.2ad117aa.svg" alt="">
          </div>
        </div>
      </body>
    </html>
  `);

  const doc = dom.window.document;

  function cwPageInfo(doc) {
    if (!doc || !doc.body) return null;
    const bodyText = doc.body.innerText || doc.body.textContent || '';
    let m = bodyText.match(/(\d+)\s*\/\s*(\d+)/);
    if (m) return { cur: +m[1], total: +m[2] };

    const inp = doc.querySelector('input[class*="page"], input[type="number"], .footer-page input, input');
    const totalMatch = bodyText.match(/\/\s*(\d+)/);
    if (inp && totalMatch) {
      const curVal = +(inp.value || inp.getAttribute('value') || 1);
      const totalVal = +totalMatch[1];
      if (totalVal > 0) return { cur: curVal, total: totalVal };
    }
    return null;
  }

  // 1. 测试 cwPageInfo 解析（从 input.value 提取 1，从文本提取 45）
  const info = cwPageInfo(doc);
  assert.ok(info, '成功通过 input + / 45 提取到页码信息');
  assert.strictEqual(info.cur, 1, '当前页为 1');
  assert.strictEqual(info.total, 45, '总页数为 45');

  // 2. 测试查找 toRight3 末页按钮
  const lastBtn = doc.querySelector('img.footer-icon[src*="toRight3"], [src*="toRight3"]');
  assert.ok(lastBtn, '成功找到 toRight3 末页图标按钮');
  assert.strictEqual(lastBtn.tagName.toLowerCase(), 'img');
  assert.strictEqual(lastBtn.getAttribute('data-v-b5e0f2e8'), '');

  // 3. 模拟点击事件测试
  let clickedParent = false;
  let clickedImg = false;
  lastBtn.parentElement.addEventListener('click', () => { clickedParent = true; });
  lastBtn.addEventListener('click', () => { clickedImg = true; });

  lastBtn.click();
  lastBtn.parentElement.click();

  assert.strictEqual(clickedImg, true, 'img 自身响应了点击');
  assert.strictEqual(clickedParent, true, 'img 的父容器按钮响应了点击');
});

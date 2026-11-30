import { JSDOM } from 'jsdom';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const SCRIPT_PATH = path.resolve(import.meta.dirname, '..', 'taoke.user.js');

function createDomEnv(html, url = 'https://talent.shixizhi.huawei.com/course/exper-test', store = new Map()) {
  const dom = new JSDOM(html, { url, runScripts: 'dangerously' });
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
  const mockGM = {
    GM_getValue: (k, def) => (store.has(k) ? store.get(k) : def),
    GM_setValue: (k, v) => { store.set(k, v); },
    GM_deleteValue: (k) => { store.delete(k); },
    GM_addStyle: () => {},
    GM_registerMenuCommand: () => {},
    GM_xmlhttpRequest: () => {},
  };
  Object.assign(window, mockGM);
  Object.assign(global, mockGM);

  const code = fs.readFileSync(SCRIPT_PATH, 'utf8');
  window.eval(code);
  return { dom, window, document, api: window.__TAOKE, store };
}

test('实验课目录：展开折叠文件夹并跳过父章节“实验”，准确进入首子节“实验准备”', async () => {
  const env = createDomEnv(`<!DOCTYPE html><html><body>
    <div class="catalog-tree">
      <div class="tree-node">
        <div class="tree-node-content is-current" id="n-intro">
          <span class="header-icon"><svg><use xlink:href="#icon-catalog-graphic"></use></svg></span>
          <span class="text">实验说明</span>
          <i class="anticon-check"></i>
        </div>
        <div class="tree-node-children"></div>
      </div>
      <div class="tree-node">
        <div class="tree-node-content" id="n-folder">
          <span class="header-icon"><span class="anticon anticon-caret-right"></span></span>
          <span class="text">实验</span>
        </div>
        <div class="tree-node-children" id="folder-children">
          <div class="tree-node">
            <div class="tree-node-content" id="n-prep">
              <span class="header-icon"><svg><use xlink:href="#icon-catalog-graphic"></use></svg></span>
              <span class="text">实验准备</span>
            </div>
          </div>
          <div class="tree-node">
            <div class="tree-node-content" id="n-impl">
              <span class="header-icon"><svg><use xlink:href="#icon-catalog-edm-document"></use></svg></span>
              <span class="text">实验实施</span>
            </div>
          </div>
        </div>
      </div>
      <div class="tree-node">
        <div class="tree-node-content" id="n-think">
          <span class="header-icon"><svg><use xlink:href="#icon-catalog-graphic"></use></svg></span>
          <span class="text">思考题</span>
        </div>
      </div>
    </div>
  </body></html>`);

  try {
    await new Promise((r) => setTimeout(r, 80));
    const { document, api } = env;
    const folder = document.getElementById('n-folder');
    const prep = document.getElementById('n-prep');
    const impl = document.getElementById('n-impl');
    const think = document.getElementById('n-think');
    const childrenBox = document.getElementById('folder-children');

    assert.equal(api.isFolderNode(folder), true, '带展开箭头且无学习图标的「实验」应被识别为文件夹节点');
    assert.equal(api.isFolderNode(prep), false, '实验准备(#icon-catalog-graphic)应被识别为学习叶子节点');
    assert.equal(api.isFolderNode(impl), false, '实验实施(#icon-catalog-edm-document)应被识别为学习叶子节点');

    let folderClicks = 0, prepClicks = 0;
    folder.addEventListener('click', () => {
      folderClicks++;
      childrenBox.classList.add('is-expanded');
    });
    prep.addEventListener('click', () => {
      prepClicks++;
      document.getElementById('n-intro').classList.remove('is-current');
      prep.classList.add('is-current');
    });

    assert.equal(api.detectType(), 'courseware', '#icon-catalog-graphic 节点应准确判定为 courseware');
    const ok = await api.next();
    assert.equal(ok, true, 'advance 应成功推进到下一个学习子节');
    assert.equal(folderClicks, 1, '仅在展开文件夹时点击一次文件夹');
    assert.equal(prepClicks, 1, '跳过文件夹本身，准确点击子节「实验准备」');
    assert.equal(api.currentNodeText(), '实验准备', '当前小节应精确停在「实验准备」而非文件夹或跳过');
    assert.equal(api.isFolderNode(think), false, '思考题应识别为学习节点');
  } finally {
    env.api.stop?.();
    env.dom.window.close();
  }
});

test('80% 进度评价引导弹窗自动点取消关闭，绝不触发确认拉起评价模态', async () => {
  const env = createDomEnv(`<!DOCTYPE html><html><body>
    <div role="dialog" class="klt-modal" id="dlg">
      <div>学习进度已超过80%，快来评价吧！</div>
      <button id="btn-cancel">取消</button>
      <button id="btn-ok">确认</button>
    </div>
  </body></html>`);

  try {
    await new Promise((r) => setTimeout(r, 80));
    const { document, api } = env;
    let cancelClicks = 0, okClicks = 0;
    document.getElementById('btn-cancel').addEventListener('click', () => { cancelClicks++; });
    document.getElementById('btn-ok').addEventListener('click', () => { okClicks++; });

    const handled = api.autoConfirm();
    assert.equal(handled, true, 'autoConfirm 应处理评价引导弹窗');
    assert.equal(cancelClicks, 1, '应自动点击「取消」关闭引导');
    assert.equal(okClicks, 0, '绝不能点「确认」把写评价窗弹出来');
  } finally {
    env.api.stop?.();
    env.dom.window.close();
  }
});

test('多实验外壳页翻页查找下一门未完成课程，并免疫门户进度条同步延迟', async () => {
  const store = new Map();
  let pageNo = 0;
  const pageData = [
    [
      { title: '实验1-Wireshark', prog: 100, active: false, url: 'https://e.huawei.com/cn/talent/outPage/#/sxz-course/home?courseId=c1&id=101' },
      { title: '实验2-ARP协议', prog: 20, active: true, url: 'https://e.huawei.com/cn/talent/outPage/#/sxz-course/home?courseId=c2&id=102' },
    ],
    [
      { title: '实验3-DHCP协议', prog: 0, active: false, url: 'https://e.huawei.com/cn/talent/outPage/#/sxz-course/home?courseId=c3&id=103' },
    ],
  ];

  const env = createDomEnv(`<!DOCTYPE html><html><body>
    <div class="exper-directory-wrapper">
      <div class="icon-arrow"><div class="icon-left icon-grey" id="btn-left"></div></div>
      <div class="exper-directory-container"><div class="exper-directory-content" id="bar-content"></div></div>
      <div class="icon-arrow icon-arrow-right"><div class="icon-right" id="btn-right"></div></div>
    </div>
  </body></html>`, 'https://e.huawei.com/cn/talent/outPage/#/sxz-course/home?courseId=c2&id=102', store);

  try {
    await new Promise((r) => setTimeout(r, 80));
    const { document, window, api } = env;
    const openedUrls = [];
    window.open = (u) => { openedUrls.push(u); return null; };

    const renderPage = () => {
      const box = document.getElementById('bar-content');
      box.innerHTML = '';
      for (const item of pageData[pageNo]) {
        const div = document.createElement('div');
        div.className = 'exper-directory-item' + (item.active ? ' bordered' : '');
        div.innerHTML = `<div class="items-intro">${item.title}</div><div role="progressbar" aria-valuenow="${item.prog}"></div>`;
        div.addEventListener('click', () => window.open(item.url));
        box.appendChild(div);
      }
      document.getElementById('btn-right').className = 'icon-right' + (pageNo >= pageData.length - 1 ? ' icon-grey' : '');
      document.getElementById('btn-left').className = 'icon-left' + (pageNo <= 0 ? ' icon-grey' : '');
    };
    renderPage();

    document.getElementById('btn-right').addEventListener('click', () => {
      if (pageNo + 1 < pageData.length) { pageNo++; renderPage(); }
    });
    document.getElementById('btn-left').addEventListener('click', () => {
      if (pageNo > 0) { pageNo--; renderPage(); }
    });

    assert.equal(api.hasExperBar(), true, '应识别出多实验外壳页顶栏');
    api.setBatchActive(true);
    const switched = await api.advanceExperCourse();
    assert.equal(switched, true, '应成功找到下一门未完成实验课并触发切换');
    assert.ok(window.location.href.includes('id=103'), '应翻页跳过 100% 的实验1和刚刷完但门户仍延迟显示 20% 的实验2，将当前页切到实验3');
    assert.equal(openedUrls.length, 0, 'captureOpenUrlAndGo 应临时拦截 window.open 并阻止真开新标签页');
    window.open('verify-restored');
    assert.deepEqual(openedUrls, ['verify-restored'], '拦截完成后应完整恢复原始 window.open');

    const batch = api.loadBatch();
    assert.equal(batch.active, true, '切往下一门课程后连刷状态保持激活');
    assert.ok(batch.done['id:102'] && batch.done['t:实验2-ARP协议'], '已完成实验2应记入本地缓存防止门户延迟造成死循环');
  } finally {
    env.api.stop?.();
    env.dom.window.close();
  }
});

test('班级详情汇总页 course-details 过滤已完成与体系化课程，识别待学实验数', async () => {
  const env = createDomEnv(`<!DOCTYPE html><html><body>
    <div class="class-content-card">
      <div class="course-card"><span class="course-name">计算机网络V1.0</span><div class="button-register">去学习</div></div>
    </div>
    <div class="class-content-card">
      <span class="course-name">实验1</span>
      <div role="progressbar" aria-valuenow="100"></div>
      <div class="button-register">去学习</div>
    </div>
    <div class="class-content-card">
      <span class="course-name">实验2</span>
      <div role="progressbar" aria-valuenow="20"></div>
      <div class="button-register">去学习</div>
    </div>
  </body></html>`, 'https://e.huawei.com/cn/talent/#/course/course-details?applicationId=1789440723066');

  try {
    await new Promise((r) => setTimeout(r, 150));
    const { document, api } = env;
    assert.equal(api.isCourseDetailsPage(), true, '应正确识别班级详情汇总页');
    const status = document.getElementById('sxz-status')?.innerText || '';
    const toggle = document.getElementById('sxz-toggle')?.innerText || '';
    assert.ok(status.includes('自动进入并连刷'), '汇总页应挂载一键连刷提示面板');
    assert.ok(toggle.includes('开始连刷 (1)'), '应准确统计剩余 1 门未完成实验课');
  } finally {
    env.api.stop?.();
    env.dom.window.close();
  }
});

test('全部内容小节均已打绿勾时跳过底部原生「下一讲」，直接触发 courseDone', async () => {
  const env = createDomEnv(`<!DOCTYPE html><html><body>
    <div class="catalog-tree">
      <div class="tree-node">
        <div class="tree-node-content" id="n-intro">
          <span class="header-icon"><svg><use xlink:href="#icon-catalog-graphic"></use></svg></span>
          <span class="text">实验说明</span><i class="anticon-check"></i>
        </div>
      </div>
      <div class="tree-node">
        <div class="tree-node-content" id="n-folder">
          <span class="header-icon"><span class="anticon anticon-caret-right"></span></span>
          <span class="text">实验</span><i class="anticon-check"></i>
        </div>
        <div class="tree-node-children is-expanded">
          <div class="tree-node">
            <div class="tree-node-content is-current" id="n-prep">
              <span class="header-icon"><svg><use xlink:href="#icon-catalog-graphic"></use></svg></span>
              <span class="text">实验准备</span><i class="anticon-check"></i>
            </div>
          </div>
          <div class="tree-node">
            <div class="tree-node-content" id="n-impl">
              <span class="header-icon"><svg><use xlink:href="#icon-catalog-edm-document"></use></svg></span>
              <span class="text">实验实施</span><i class="anticon-check"></i>
            </div>
          </div>
        </div>
      </div>
    </div>
    <button class="next-btn" id="native-next">下一讲</button>
  </body></html>`);

  try {
    await new Promise((r) => setTimeout(r, 80));
    const { document, api } = env;
    let nativeClicks = 0;
    document.getElementById('native-next').addEventListener('click', () => { nativeClicks++; });

    const ok = await api.next();
    assert.equal(ok, false);
    assert.equal(nativeClicks, 0, '所有小节都已完成打勾时不应再去点平台原生「下一讲」重走一遍');
    assert.equal(api.state._courseFinished, true, '应标记本门课程已完成');
    assert.ok((api.getState().note || '').includes('本门课程已全部完成'), '应提示本门课程已全部完成');
  } finally {
    env.api.stop?.();
    env.dom.window.close();
  }
});

test('跨实验切课后即使内嵌 iframe 加载超过 90 秒才上报待机状态，顶层仍能补发 start 恢复连刷', async () => {
  const store = new Map();
  store.set('taoke_batch_v1', JSON.stringify({ active: true, ts: Date.now(), done: {} }));
  const env = createDomEnv(`<!DOCTYPE html><html><body>
    <div class="exper-directory-wrapper">
      <div class="exper-directory-item bordered"><div class="items-intro">实验3-DHCP协议</div></div>
    </div>
    <iframe class="sxz-iframe" id="sub-frame" src="https://talent.shixizhi.huawei.com/course/1"></iframe>
  </body></html>`, 'https://e.huawei.com/cn/talent/outPage/#/sxz-course/home?courseId=c3&id=103', store);

  const realWinNow = env.window.Date.now;
  try {
    await new Promise((r) => setTimeout(r, 120));
    const { document, window, api } = env;
    const cmds = [];
    const subWin = document.getElementById('sub-frame').contentWindow;
    subWin.postMessage = (msg) => { cmds.push(msg); };

    assert.ok(api.state._autoResumeUntil >= realWinNow() + 120000, '跨页自动续刷窗口应至少保留 2 分钟以上');

    // 模拟 90 秒后子帧才完成 single-spa 加载并上报首个非 running 状态
    const baseTime = realWinNow();
    window.Date.now = () => baseTime + 90000;
    api.state._lastAutoStartSentAt = 0;
    window.dispatchEvent(new window.MessageEvent('message', {
      data: { __taoke: 'state', s: { running: false, node: '实验准备' } },
    }));

    assert.ok(cmds.some((m) => m && m.__taoke === 'cmd' && m.cmd === 'start'), '超过 90 秒后收到子帧待机态仍应补发 start');

    window.dispatchEvent(new window.MessageEvent('message', {
      data: { __taoke: 'state', s: { running: true, node: '实验准备' } },
    }));
    assert.equal(api.state._autoResumeUntil, 0, '确认子帧已启动运行后应关闭待恢复窗口');
  } finally {
    env.window.Date.now = realWinNow;
    env.api.stop?.();
    env.dom.window.close();
  }
});

test('顶层外框收到 scrollHost 消息且 iframe 底边被视口遮挡时，自动滚动页面露出 iframe 底部', async () => {
  const env = createDomEnv(`<!DOCTYPE html><html><body>
    <div class="exper-directory-wrapper">
      <div class="exper-directory-item bordered"><div class="items-intro">实验5-配置IP</div></div>
    </div>
    <iframe class="sxz-iframe" id="sub-frame" src="https://talent.shixizhi.huawei.com/course/1"></iframe>
  </body></html>`, 'https://e.huawei.com/cn/talent/outPage/#/sxz-course/home?courseId=c5&id=105');

  try {
    await new Promise((r) => setTimeout(r, 120));
    const { document, window } = env;
    const subFrame = document.getElementById('sub-frame');
    subFrame.getBoundingClientRect = () => ({ top: 250, bottom: 1050, height: 800, left: 0, right: 1200, width: 1200 });
    Object.defineProperty(window, 'innerHeight', { value: 876, configurable: true });
    const scrolls = [];
    window.scrollTo = (opts) => scrolls.push(opts);

    window.dispatchEvent(new window.MessageEvent('message', { data: { __taoke: 'scrollHost' } }));
    assert.equal(scrolls.length, 1, '应触发一次顶层窗口向下滚动');
    assert.ok(scrolls[0].top >= 1050 - 876, '滚动距离应足够使 iframe 底部露出可视区域');
  } finally {
    env.api.stop?.();
    env.dom.window.close();
  }
});

test('前序小节若异常未打勾，advance() 最多回扫补漏 1 次后结束本课，不陷入无限循环', async () => {
  const env = createDomEnv(`<!DOCTYPE html><html><body>
    <div class="catalog-tree">
      <div class="tree-node">
        <div class="tree-node-content" id="n1">
          <span class="header-icon"><svg><use xlink:href="#icon-catalog-graphic"></use></svg></span>
          <span class="text">实验说明</span>
        </div>
      </div>
      <div class="tree-node">
        <div class="tree-node-content is-current" id="n2">
          <span class="header-icon"><svg><use xlink:href="#icon-catalog-graphic"></use></svg></span>
          <span class="text">思考题</span><i class="anticon-check"></i>
        </div>
      </div>
    </div>
  </body></html>`);

  try {
    await new Promise((r) => setTimeout(r, 80));
    const { document, api } = env;
    const n1 = document.getElementById('n1');
    const n2 = document.getElementById('n2');
    let n1Clicks = 0;
    n1.addEventListener('click', () => {
      n1Clicks++;
      n2.classList.remove('is-current');
      n1.classList.add('is-current');
    });

    // 第 1 次到达末尾时允许回扫补学未打勾的前序小节 n1
    const firstSwitch = await api.next();
    assert.equal(firstSwitch, true);
    assert.equal(n1Clicks, 1, '第 1 次应回扫点击 n1 补漏');

    // 模拟走完后回到 n2，但 n1 仍因平台异常未出现对勾
    n1.classList.remove('is-current');
    n2.classList.add('is-current');
    api.state._lastAdvanceAt = 0;

    const secondSwitch = await api.next();
    assert.equal(secondSwitch, false);
    assert.equal(n1Clicks, 1, '已回扫过的 n1 不应再次被循环触发');
    assert.equal(api.state._courseFinished, true, '防止死循环卡死，应直接结束本课');
  } finally {
    env.api.stop?.();
    env.dom.window.close();
  }
});

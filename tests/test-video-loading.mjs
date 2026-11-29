import { JSDOM } from 'jsdom';
import test from 'node:test';
import assert from 'node:assert';
import fs from 'fs';

function createSandbox(html) {
  const dom = new JSDOM(html, {
    url: 'https://talent.shixizhi.huawei.com/course/video-test',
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

test('视频页面防“页面加载中…”卡死与防重复seek测试', async () => {
  // 场景1：当前目录项内第一个 span 是空图标容器
  const dom1 = createSandbox(`<!DOCTYPE html><html><body>
    <div class="tree-node-content is-current">
      <span class="header-icon"><svg></svg></span>
      <span class="kltCourse-progress"></span>
      <div class="node-label">1.1 网络概念</div>
    </div>
  </body></html>`);
  await new Promise((r) => setTimeout(r, 100));

  assert.strictEqual(dom1.window.__TAOKE.currentNodeText(), '1.1 网络概念', '节点内含空图标 span 时仍能正确提取小节标题');
  assert.strictEqual(dom1.window.__TAOKE.detectType(), 'video', '正确判定为 video 而非 loading');
  dom1.window.close();

  // 场景2：无目录树节点文本时，只要存在可见且具备媒体信息的 video，直接判定为 video
  const dom2 = createSandbox(`<!DOCTYPE html><html><body>
    <video id="hidden-v" style="display:none"></video>
    <video id="main-v" src="https://example.com/lesson.mp4"></video>
  </body></html>`);
  await new Promise((r) => setTimeout(r, 100));

  const mainV = dom2.window.document.getElementById('main-v');
  Object.defineProperty(mainV, 'readyState', { value: 2, configurable: true });
  Object.defineProperty(mainV, 'duration', { value: 120, configurable: true });
  let curTime = 10;
  let seekCount = 0;
  Object.defineProperty(mainV, 'currentTime', {
    get: () => curTime,
    set: (val) => { curTime = val; seekCount++; },
    configurable: true,
  });

  const sortedVids = dom2.window.__TAOKE.findVideos();
  assert.strictEqual(sortedVids[0].id, 'main-v', '可见活跃视频应优先于 display:none 残余视频');
  assert.strictEqual(dom2.window.__TAOKE.detectType(), 'video', '无目录文本但视频就绪时直接判定为 video');

  // 场景3：防抖 seek 验证（3秒内连续调用不打断播放器加载流）
  const firstOk = dom2.window.__TAOKE.seekToNearEnd(mainV);
  assert.strictEqual(firstOk, true, '首次允许跳转至结尾');
  assert.strictEqual(seekCount, 1);
  // 模拟关键帧吸附导致 currentTime 回退到 dur - 2.5
  curTime = 117.5;
  const secondOk = dom2.window.__TAOKE.seekToNearEnd(mainV);
  assert.strictEqual(secondOk, false, '3秒内防抖拦截，不重复打断缓冲');
  assert.strictEqual(seekCount, 1);

  dom2.window.close();
});

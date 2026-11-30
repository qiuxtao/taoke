import { JSDOM } from 'jsdom';
import test from 'node:test';
import assert from 'node:assert';
import fs from 'fs';

test('DOM 面板加载与按钮点击交互测试', async (t) => {
  const dom = new JSDOM('<!DOCTYPE html><html><head></head><body><div class="tree-node-content is-current">1.1 测试小节</div></body></html>', {
    url: 'https://talent.shixizhi.huawei.com/course/test',
    runScripts: 'dangerously',
  });

  const gmStore = new Map();
  const mockGM = {
    GM_getValue: (k, def) => (gmStore.has(k) ? gmStore.get(k) : def),
    GM_setValue: (k, v) => { gmStore.set(k, v); },
    GM_deleteValue: (k) => { gmStore.delete(k); },
    GM_addStyle: () => {},
    GM_registerMenuCommand: () => {},
    GM_xmlhttpRequest: () => {},
  };
  Object.assign(dom.window, mockGM);
  Object.assign(global, mockGM);

  // 执行脚本源码
  const code = fs.readFileSync('d:/Repositories/taoke/taoke.user.js', 'utf8');
  dom.window.eval(code);

  try {
    // 等待 UI 初始化
    await new Promise((r) => setTimeout(r, 900));

    const panel = dom.window.document.getElementById('sxz-panel');
    assert.ok(panel, '面板元素成功挂载到 DOM');

    // 测试面板头部文案与版本号排布
    const titles = panel.querySelector('#sxz-head .titles');
    assert.ok(titles, '找到头部标题栏');
    assert.ok(titles.textContent.includes('桃课'), '标题包含桃课');
    const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    assert.ok(titles.textContent.includes(`v${pkg.version}`), '标题右侧包含版本号');
    assert.strictEqual(titles.textContent.includes('shixizhi'), false, '头部标题不包含 shixizhi');

    // 测试设置按钮已移除
    const gear = panel.querySelector('#sxz-gear');
    assert.strictEqual(gear, null, '设置按钮已移除');

    // 测试配置面板通过横幅打开
    const cfg = panel.querySelector('#sxz-config');
    assert.ok(cfg, '找到配置面板');
    assert.strictEqual(cfg.classList.contains('open'), false, '配置面板默认折叠');

    const banner = panel.querySelector('#sxz-banner');
    assert.ok(banner, '找到未配置横幅');
    banner.click();
    assert.strictEqual(cfg.classList.contains('open'), true, '点击未配置横幅后配置面板成功展开');

    // 测试多余选项已移除并默认开启，且深度思考开关已替换为自定义请求体参数输入框
    assert.strictEqual(panel.querySelector('#cf-videofast'), null, '视频秒过选项已移除');
    assert.strictEqual(panel.querySelector('#cf-autonext'), null, '自动下一讲选项已移除');
    assert.strictEqual(panel.querySelector('#cf-quizauto'), null, '测验自动答选项已移除');
    assert.strictEqual(panel.querySelector('#cf-force'), null, '强制重答选项已移除');
    assert.strictEqual(panel.querySelector('#cf-dwell'), null, '课件停留选项已移除');
    assert.strictEqual(panel.querySelector('#cf-final'), null, '结课测试选项已移除');
    assert.strictEqual(panel.querySelector('#cf-retry'), null, '重测次数选项已移除');
    assert.strictEqual(panel.querySelector('#cf-think'), null, '旧深度思考复选框已移除');
    const extraBox = panel.querySelector('#cf-extrabody');
    assert.ok(extraBox, '存在自定义请求体参数 (JSON) 输入框');
    assert.strictEqual(panel.querySelector('[data-preset]'), null, '不提供快捷预设按钮');

    extraBox.value = '{"reasoning":{"effort":"none"}}';
    extraBox.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    assert.strictEqual(dom.window.__TAOKE.cfg.customExtraBody, extraBox.value, '输入合法 JSON 同步保存到 CFG.customExtraBody');
    assert.ok(panel.querySelector('#sxz-cfgmsg').textContent.includes('已自动保存'), '合法 JSON 提示已自动保存');

    // 测试非法 JSON 实时校验提示
    extraBox.value = '{bad-json';
    extraBox.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    assert.ok(panel.querySelector('#sxz-cfgmsg').textContent.includes('格式错误'), '非法 JSON 应在设置提示区标出格式错误');
    extraBox.value = '';
    extraBox.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    assert.strictEqual(dom.window.__TAOKE.cfg.customExtraBody, '', '清空输入可恢复默认');

    assert.ok(panel.querySelector('#cf-bankurl'), '存在私有题库 URL 输入框');
    assert.ok(panel.querySelector('#cf-banktoken'), '存在私有题库 Token 输入框');
    assert.ok(panel.querySelector('#cf-banktest'), '存在测试题库按钮');

    // 验证已移除所有硬编码预设模型，默认模型为空且自定义模型输入框直接可见
    const modelSel = panel.querySelector('#cf-modelsel');
    const modelInp = panel.querySelector('#cf-model');
    const optVals = [...modelSel.options].map((o) => o.value);
    assert.deepStrictEqual(optVals, ['__other__'], '无缓存时模型下拉仅保留“其他/自定义”，不再含硬编码预设模型');
    assert.strictEqual(modelSel.value, '__other__', '默认选中自定义模型入口');
    assert.strictEqual(modelInp.style.display, 'block', '自定义模型输入框默认可见');
    assert.strictEqual(dom.window.__TAOKE.cfg.model, '', '默认模型为空字符串而非 deepseek-chat');
    modelInp.value = 'custom-test-model';
    modelInp.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    assert.strictEqual(dom.window.__TAOKE.cfg.model, 'custom-test-model', '输入自定义模型同步保存到 CFG.model');
    modelInp.value = '';
    modelInp.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    assert.strictEqual(dom.window.__TAOKE.cfg.model, '', '清空自定义模型恢复为空');

    assert.strictEqual(dom.window.__TAOKE.cfg.videoFast, true, '视频秒过默认开启');
    assert.strictEqual(dom.window.__TAOKE.cfg.autoNext, true, '自动下一讲默认开启');
    assert.strictEqual(dom.window.__TAOKE.cfg.quizAuto, true, '测验自动答默认开启');
    assert.strictEqual(dom.window.__TAOKE.cfg.autoFinalTest, true, '结课测试默认自动');
    assert.strictEqual(dom.window.__TAOKE.cfg.mute, true, '默认无声静音');
    assert.strictEqual(dom.window.__TAOKE.cfg.quizRetryMax, 1, '默认未满分重测 1 次');

    // 测试状态栏合并与隐藏视频/完成行
    const metaText = panel.querySelector('#sxz-meta').textContent;
    assert.strictEqual(metaText.includes('视频'), false, '不再显示视频行');
    assert.strictEqual(metaText.includes('完成'), false, '不再显示完成行');
    assert.strictEqual(metaText.includes('状态'), false, '不再单独显示状态行');
    assert.ok(metaText.includes('当前'), '保留当前节点显示');
    assert.ok(metaText.includes('AI'), '保留 AI 显示');
    const statusEl = panel.querySelector('#sxz-status');
    assert.ok(statusEl.textContent.includes('已暂停'), '合并后的状态栏显示已暂停');
    assert.strictEqual(statusEl.querySelector('.tk-st-sub'), null, '无重复的已暂停或待机冗余副文本');

    // 测试点击开始/暂停按钮
    const toggleBtn = panel.querySelector('#sxz-toggle');
    assert.ok(toggleBtn, '找到开始/暂停按钮');
    toggleBtn.click(); // 不抛出任何异常

    // 测试静音控制已移除
    assert.strictEqual(panel.querySelector('#sxz-mute'), null, '静音按钮已移除');
  } finally {
    try { dom.window.clearTimeout(dom.window.__tk_save_t); } catch {}
    if (dom.window.__TAOKE && dom.window.__TAOKE.stop) {
      dom.window.__TAOKE.stop();
    }
    dom.window.close();
  }
});

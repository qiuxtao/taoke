// ==UserScript==
// @name         桃课
// @namespace    https://github.com/qiuxtao/taoke
// @version      1.3.3
// @description  华为实习之全自动刷课助手：视频秒过(直跳结尾/静音/倍速)+课件/图文/文档秒过(直跳底部/快速翻页/点完成学习/等绿勾)+随堂测验与结课考试(单选/多选/判断/填空全自动,本地+私有云题库优先+OpenAI兼容模型兜底)+自动下一讲。
// @author       qiuxtao
// @updateURL    https://raw.githubusercontent.com/qiuxtao/taoke/main/taoke.user.js
// @downloadURL  https://raw.githubusercontent.com/qiuxtao/taoke/main/taoke.user.js
// @match        https://talent.shixizhi.huawei.com/*
// @match        https://*.shixizhi.huawei.com/*
// @match        https://e.huawei.com/*
// @connect      *
// @grant        GM_xmlhttpRequest
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_deleteValue
// @grant        GM_addStyle
// @grant        GM_registerMenuCommand
// @run-at       document-start
// ==/UserScript==

(function () {
  'use strict';
  const W = (typeof unsafeWindow !== 'undefined') ? unsafeWindow : window;
  const HOST = location.hostname, PATH = location.pathname;
  const IS_TOP = window.top === window.self;
  const IS_SHIXIZHI = /shixizhi\.huawei\.com$/.test(HOST);
  const IS_VIEWER = /\/edm3client\/|\/preview|\/static\/index\.html/i.test(PATH); // 课件文档查看器子帧

  /* ===================== 配置(GM 跨帧共享) ===================== */
  const MODELS_CACHE_K = 'sxz_models_cache';
  const LOCKED_CFG = { videoFast: true, autoNext: true, quizAuto: true, autoFinalTest: true, mute: true, quizRetryMax: 1, answerSource: 'ai_bank' };
  const DEF = Object.assign({ provider: 'custom', keys: {}, baseURL: '', model: '', customExtraBody: '', bankURL: '', bankToken: '', rate: 1, antiIdle: true }, LOCKED_CFG);
  const K = 'taoke_cfg_v2'; function getStoredRaw(k, fb) { try { return GM_getValue(k, GM_getValue('sxz_' + k.replace('taoke_', ''), fb)); } catch(e) { return fb; } }
  function loadCfg() { try { return Object.assign({}, DEF, JSON.parse(getStoredRaw(K, '{}')), LOCKED_CFG); } catch (e) { return Object.assign({}, DEF); } }
  function saveCfg() { GM_setValue(K, JSON.stringify(CFG)); }
  let CFG = loadCfg();
  const KNOWN_K = 'taoke_known_v1';
  const SYNC_K = 'taoke_synced_v1';
  const HARVEST_K = 'taoke_exam_harvested_v1';
  let BANK = {}; try { BANK = JSON.parse(getStoredRaw('taoke_bank', '{}')); } catch (e) { BANK = {}; }
  let KNOWN_BANK = {}; try { KNOWN_BANK = JSON.parse(getStoredRaw(KNOWN_K, '{}')) || {}; } catch (e) { KNOWN_BANK = {}; }
  let SYNCED_BANK = {}; try { SYNCED_BANK = JSON.parse(getStoredRaw(SYNC_K, '{}')) || {}; } catch (e) { SYNCED_BANK = {}; }
  let HARVESTED_EXAMS = {}; try { HARVESTED_EXAMS = JSON.parse(getStoredRaw(HARVEST_K, '{}')) || {}; } catch (e) { HARVESTED_EXAMS = {}; }
  const BATCH_K = 'taoke_batch_v1';
  const BATCH_TTL_MS = 15 * 60 * 1000;
  function loadBatch() {
    try {
      const b = JSON.parse(GM_getValue(BATCH_K, '{}')) || {};
      if (!b || !b.active || !b.ts || (Date.now() - b.ts > BATCH_TTL_MS)) return { active: false, ts: 0, done: {} };
      b.done = b.done || {};
      return b;
    } catch (e) { return { active: false, ts: 0, done: {} }; }
  }
  function saveBatch(b) { try { GM_setValue(BATCH_K, JSON.stringify(b || { active: false, ts: 0, done: {} })); } catch (e) {} }
  function markCourseDoneInBatch(keys) {
    const b = loadBatch();
    if (!b.active) return;
    (keys || []).filter(Boolean).forEach((k) => { b.done['' + k] = Date.now(); });
    b.ts = Date.now();
    saveBatch(b);
  }
  function setBatchActive(active) {
    const b = active ? loadBatch() : { active: false, ts: 0, done: {} };
    b.active = !!active;
    b.ts = active ? Date.now() : 0;
    b.done = b.done || {};
    saveBatch(b);
  }
  const cleanBaseUrl = (u) => (u || '').trim().replace(/\/+$/, '');
  function apiBase() { return cleanBaseUrl(CFG.baseURL); }
  function apiModel() { return (CFG.model || '').trim(); }
  function apiKey() { return (CFG.keys && (CFG.keys.custom || CFG.keys[CFG.provider] || CFG.keys.deepseek || Object.values(CFG.keys)[0])) || ''; }

  /* 模型下拉：缓存拉取的模型 + 当前模型 + 「其他/自定义…」兜底 */
  const OTHER = '__other__';
  function getModelsCache() { try { return JSON.parse(GM_getValue(MODELS_CACHE_K, '[]')) || []; } catch (e) { return []; } }
  function modelOptions() { return [...new Set([...getModelsCache(), CFG.model].filter(Boolean))]; }
  function fillModelSelect(sel, inp, value) {
    if (!sel) return;
    const list = modelOptions(), inList = list.includes(value);
    sel.innerHTML = '';
    [...list, OTHER].forEach((m) => { const o = document.createElement('option'); o.value = m; o.textContent = m === OTHER ? '其他 / 自定义…' : m; sel.appendChild(o); });
    sel.value = inList ? value : (value ? OTHER : (list[0] || OTHER));
    if (inp) { inp.value = inList ? '' : (value || ''); inp.style.display = sel.value === OTHER ? 'block' : 'none'; }
  }
  function syncCustom(sel, inp) { if (!sel || !inp) return; inp.style.display = sel.value === OTHER ? 'block' : 'none'; if (sel.value === OTHER) inp.focus(); }
  function pickModel(sel, inp, fallback = '') { if (!sel) return fallback; return (sel.value === OTHER ? (inp ? inp.value.trim() : '') : sel.value) || fallback; }

  const log = (...a) => console.log('%c[桃课 桃课]', 'color:#0f7b6c;font-weight:bold', ...a);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const q = (s, r) => { try { return (r || document).querySelector(s); } catch (e) { return null; } };
  const qa = (s, r) => { try { return [...(r || document).querySelectorAll(s)]; } catch (e) { return []; } };
  const vis = (el) => el && el.offsetParent !== null;
  function isTaokeUiEl(el) {
    try { return !!(el && typeof el.closest === 'function' && el.closest('#sxz-panel, #sxz-fab')); } catch (e) { return false; }
  }
  // 读取宿主页面正文文本，剔除桃课悬浮窗(#sxz-panel/#sxz-fab)，避免面板状态栏文本干扰题号/得分匹配
  function pageBodyText() {
    const b = typeof document !== 'undefined' && document ? document.body : null;
    if (!b) return '';
    const children = b.childNodes;
    if (!children || !children.length) return b.innerText || b.textContent || '';
    let hasUi = false;
    for (let i = 0; i < children.length; i++) {
      const id = children[i] && children[i].id;
      if (id === 'sxz-panel' || id === 'sxz-fab') { hasUi = true; break; }
    }
    if (!hasUi) return b.innerText || b.textContent || '';
    const parts = [];
    for (let i = 0; i < children.length; i++) {
      const n = children[i];
      if (!n || (n.id && (n.id === 'sxz-panel' || n.id === 'sxz-fab'))) continue;
      parts.push(n.nodeType === 1 ? (n.innerText || n.textContent || '') : (n.textContent || ''));
    }
    return parts.join('\n');
  }
  function blurActiveInput() {
    try {
      const ae = document.activeElement;
      if (ae && /^(INPUT|TEXTAREA)$/.test(ae.tagName) && typeof ae.blur === 'function') ae.blur();
    } catch (e) {}
  }

  /* ===================== lucide 线性图标 ===================== */
  function ic(name, sz) {
    const P = {
      min: '<path d="M5 12h14"/>', x: '<path d="M18 6 6 18M6 6l12 12"/>',
      play: '<path d="M6 4.5 19 12 6 19.5Z"/>', pause: '<rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/>',
      bot: '<rect x="4" y="9" width="16" height="11" rx="2"/><path d="M12 9V5"/><circle cx="12" cy="3.5" r="1.5"/><path d="M9 14h.01M15 14h.01"/>',
      refresh: '<path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 4v5h-5"/>', zap: '<path d="M13 2 4 14h7l-1 8 9-12h-7l1-8Z"/>',
      back: '<path d="M19 12H5M12 19l-7-7 7-7"/>',
      key: '<path d="M21 2 19 4M14.5 6.5 9 12a5 5 0 1 0 4 4l5.5-5.5M14.5 6.5 18 10l3-3-3.5-3.5-3 3Z"/><circle cx="6.5" cy="16.5" r="1"/>',
    };
    return `<svg class="sxz-svg" width="${sz || 16}" height="${sz || 16}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">${P[name] || ''}</svg>`;
  }

  /* ===================== 防挂机(所有帧都装) ===================== */
  function installAntiIdle() {
    if (!CFG.antiIdle) return;
    try {
      Object.defineProperty(document, 'hidden', { get: () => false, configurable: true });
      Object.defineProperty(document, 'visibilityState', { get: () => 'visible', configurable: true });
      Object.defineProperty(document, 'webkitHidden', { get: () => false, configurable: true });
      Object.defineProperty(document, 'webkitVisibilityState', { get: () => 'visible', configurable: true });
    } catch (e) {}
    ['visibilitychange', 'webkitvisibilitychange', 'blur', 'pagehide', 'freeze'].forEach((ev) => {
      const guardIdle = (e) => {
        // blur 在捕获阶段会穿向所有子元素；仅拦截窗口/文档自身切屏失焦，放行 input/textarea 等表单元素失焦
        if (ev === 'blur' && e.target && e.target.nodeType === 1) return;
        e.stopImmediatePropagation();
      };
      W.addEventListener && W.addEventListener(ev, guardIdle, true);
      document.addEventListener(ev, guardIdle, true);
    });
    try { document.hasFocus = () => true; } catch (e) {}
  }
  function poke() { if (CFG.antiIdle) { try { document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 7, clientY: 7, view: W })); } catch (e) {} } }

  /* ===== 防掉线保活:录制式网络心跳 + Worker 节拍器 + WebAudio 静音 + 合成事件(独立于 tick/STATE.running) ===== */
  const KA = { lastGet: null, worker: null, ac: null, acNode: null };
  const _KA_STATIC = /\.(js|css|png|jpe?g|gif|svg|woff2?|ttf|ico|mp4|m3u8|ts|map)(\?|$)/i;
  function _kaRecordable(u) { try { const url = new URL(u, location.href); if (!/shixizhi\.huawei\.com$/.test(url.hostname)) return null; if (_KA_STATIC.test(url.pathname)) return null; return url.href; } catch (e) { return null; } }
  function installNetRecorder() { // hook XHR/fetch,录平台最近一次成功的同域 GET,空闲重放刷 session(idle 登出根因解)
    if (!IS_SHIXIZHI) return;
    try {
      const XO = W.XMLHttpRequest && W.XMLHttpRequest.prototype.open, XS = W.XMLHttpRequest && W.XMLHttpRequest.prototype.send;
      if (XO && XS) {
        W.XMLHttpRequest.prototype.open = function (m, u) { try { this.__ka_m = ('' + m).toUpperCase(); this.__ka_u = u; } catch (e) {} return XO.apply(this, arguments); };
        W.XMLHttpRequest.prototype.send = function () { try { const s = this; if (s.__ka_m === 'GET') { const href = _kaRecordable(s.__ka_u); if (href) s.addEventListener('load', function () { try { if (s.status >= 200 && s.status < 400) KA.lastGet = href; } catch (e) {} }); } } catch (e) {} return XS.apply(this, arguments); };
      }
      const F = W.fetch;
      if (F) { W.fetch = function (input, init) { try { const m = ((init && init.method) || (input && input.method) || 'GET').toUpperCase(); const u = (typeof input === 'string') ? input : (input && input.url); if (m === 'GET') { const href = _kaRecordable(u); if (href) return F.apply(this, arguments).then((r) => { try { if (r.ok) KA.lastGet = href; } catch (e) {} return r; }); } } catch (e) {} return F.apply(this, arguments); }; }
    } catch (e) {}
  }
  function netHeartbeat() {
    if (!IS_SHIXIZHI || !CFG.antiIdle || !KA.lastGet) return;
    try { const u = KA.lastGet.replace(/([?&])_ka=\d+/, '$1').replace(/[?&]$/, ''); GM_xmlhttpRequest({ method: 'GET', url: u + (u.indexOf('?') >= 0 ? '&' : '?') + '_ka=' + Date.now(), headers: { 'X-Requested-With': 'XMLHttpRequest', 'Accept': 'application/json, text/plain, */*' }, timeout: 8000, onload: () => {}, onerror: () => {}, ontimeout: () => {} }); } catch (e) {}
  }
  function ensureAudioKeepAlive() { // 让标签被判定"正在播放音频"→ 豁免后台节流/冻结
    if (!CFG.antiIdle) return;
    try {
      const AC = W.AudioContext || W.webkitAudioContext; if (!AC) return;
      if (!KA.ac) { KA.ac = new AC(); const osc = KA.ac.createOscillator(), gain = KA.ac.createGain(); gain.gain.value = 0.0001; osc.frequency.value = 30; osc.connect(gain); gain.connect(KA.ac.destination); try { osc.start(0); } catch (e) {} KA.acNode = osc; }
      if (KA.ac.state !== 'running') { const p = KA.ac.resume(); if (p && p.catch) p.catch(() => {}); }
    } catch (e) {}
  }
  function bindAudioResume() { if (!CFG.antiIdle) return; const kick = () => ensureAudioKeepAlive(); ['pointerdown', 'keydown', 'click', 'touchstart', 'mousedown'].forEach((ev) => { try { W.addEventListener && W.addEventListener(ev, kick, { capture: true, passive: true }); } catch (e) {} try { document.addEventListener(ev, kick, { capture: true, passive: true }); } catch (e) {} }); }
  let _kaN = 0;
  function fireUserActivity() { // 合成事件:只派到 document/window(零副作用)
    if (!CFG.antiIdle) return;
    try {
      const x = 4 + (_kaN % 3), y = 4 + (_kaN % 2), mo = { bubbles: true, cancelable: true, view: W, clientX: x, clientY: y, screenX: x, screenY: y, button: 0 };
      document.dispatchEvent(new MouseEvent('mousemove', mo));
      try { document.dispatchEvent(new PointerEvent('pointermove', Object.assign({ pointerId: 1, pointerType: 'mouse', isPrimary: true }, mo))); } catch (e) {}
      try { document.dispatchEvent(new Event('scroll', { bubbles: true })); } catch (e) {}
      if (_kaN % 4 === 0) { ['keydown', 'keyup'].forEach((t) => { try { document.dispatchEvent(new KeyboardEvent(t, { bubbles: true, key: 'Shift', code: 'ShiftLeft', keyCode: 16, which: 16, view: W })); } catch (e) {} }); }
    } catch (e) {}
  }
  function keepAliveBeat() { if (!CFG.antiIdle) return; _kaN++; ensureAudioKeepAlive(); fireUserActivity(); if (_kaN % 5 === 0) netHeartbeat(); }
  function startWorkerTicker(ms) { try { const url = URL.createObjectURL(new Blob(['setInterval(function(){postMessage(1);},' + ms + ');'], { type: 'application/javascript' })); const w = new Worker(url); w.onmessage = function () { try { keepAliveBeat(); } catch (e) {} }; KA.worker = w; return true; } catch (e) { KA.worker = null; return false; } }
  function installKeepAlive() { if (!CFG.antiIdle) return; installNetRecorder(); ensureAudioKeepAlive(); bindAudioResume(); if (!startWorkerTicker(5000)) setInterval(keepAliveBeat, 5000); log('KeepAlive 启动' + (IS_SHIXIZHI ? '(net+audio+worker)' : '(audio+worker)')); }

  /* ===== 课程评价弹窗:点满星 + 提交(四重 AND 防误触) ===== */
  const EVAL_KW = /(评价|评分|打分|满意度|满意|星级|评教|comment|evaluat|satisf|review)/i;
  const EVAL_BLACK = /(已答|我的得分|及格分|交卷|下一题|上一题|结课测试|随堂测验|单选题|多选题|判断题|填空题|再测一次|确认要提交|验证码|短信|登录|退出|删除|考试须知|我已阅读)/;
  const STAR_SEL = '[class*="star"],[class*="Star"],[class*="rate-item"],[class*="rate-star"],[class*="el-rate__item"],[class*="ant-rate-star"],i[class*="rate"],svg[class*="star"],li[class*="rate"]';
  const EVAL_POP_SEL = '[class*="modal"],[class*="dialog"],[class*="Dialog"],[class*="popup"],[class*="Popup"],[class*="comment"],[class*="evaluat"],[class*="pingjia"],[class*="rate"],[class*="Rate"],[class*="satisf"],[class*="layer"],[role="dialog"]';
  const EVAL_SUBMIT = /^(提交|确定|确认|完成|提交评价|确认提交|好的)$/;
  function isVisBox(el) { if (!el) return false; try { if (el.offsetParent === null) { const cs = (el.ownerDocument.defaultView || W).getComputedStyle(el); if (!cs || cs.display === 'none' || cs.visibility === 'hidden' || +cs.opacity === 0) return false; if (cs.position !== 'fixed') return false; } const r = el.getBoundingClientRect(); return r.width > 4 && r.height > 4; } catch (e) { return false; } }
  function findStars(scope) { const raw = qa(STAR_SEL, scope).filter(isVisBox); return raw.filter((el) => !raw.some((o) => o !== el && el.contains(o))); }
  function findEvalPopup() {
    if (q('.type-name') && q('.option-list-item')) return null; // 答题中:坚决不动
    const hit = qa(EVAL_POP_SEL).filter(isVisBox).filter((p) => { const txt = (p.innerText || p.textContent || ''); if (!txt || txt.length > 1200) return false; if (!EVAL_KW.test(txt) || EVAL_BLACK.test(txt)) return false; if (!findStars(p).length) return false; return qa('button,[class*="btn"],span,a,div,p', p).some((b) => { if (!isVisBox(b) || b.children.length > 2) return false; return EVAL_SUBMIT.test((b.innerText || b.textContent || '').replace(/\s+/g, '')); }); });
    if (!hit.length) return null;
    const inner = hit.filter((p) => !hit.some((o) => o !== p && p.contains(o))); return inner[0] || hit[0];
  }
  function autoEvaluate() {
    try {
      const pop = findEvalPopup();
      if (!pop) { STATE._evalTries = 0; STATE._evalRated = false; return false; }
      const now = Date.now();
      if (STATE._evalAt && now - STATE._evalAt < 1500) return true;
      if ((STATE._evalTries || 0) > 8) return true;
      STATE._evalAt = now; STATE._evalTries = (STATE._evalTries || 0) + 1;
      const stars = findStars(pop); if (!stars.length) return false;
      const last = stars[stars.length - 1];
      const tokSel = (el) => { if (!el) return false; const cls = ('' + (el.className || '')).split(/[\s_-]+/); if (cls.some((t) => /^(active|checked|selected|full|on|current|chosen|cur)$/i.test(t))) return true; return el.getAttribute && /^(true|checked)$/i.test(el.getAttribute('aria-checked') || ''); };
      const selectedFull = tokSel(last) || tokSel(last.parentElement) || tokSel(last.firstElementChild) || STATE._evalRated;
      if (!selectedFull) {
        const goodTxt = qa('div,span,label,li,a,button', pop).filter(isVisBox).find((e) => e.children.length <= 1 && /^(非常满意|十分满意|很满意|满意|非常好|很好)$/.test((e.innerText || e.textContent || '').trim()));
        if (goodTxt) clickReal(goodTxt); else { ['mouseover', 'mousemove'].forEach((t) => { try { last.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, view: W })); } catch (e) {} }); clickReal(last); const inner = last.querySelector('div,i,span'); if (inner) clickReal(inner); }
        STATE._evalRated = true; setNote('检测到课程评价 → 已点满星', 'busy'); return true;
      }
      const btn = qa('button,[class*="btn"],span,a,div,p', pop).filter((b) => isVisBox(b) && b.children.length <= 2).find((b) => EVAL_SUBMIT.test((b.innerText || b.textContent || '').replace(/\s+/g, '')));
      if (btn) { clickReal(btn); setNote('课程评价已提交', 'ok'); STATE._evalTries = 0; STATE._evalAt = now; return true; }
      return false;
    } catch (e) { return false; }
  }

  /* ============================================================ *
   *  引擎(运行在 shixizhi 主学习帧):视频/课件/测验/下一讲
   * ============================================================ */
  const STATE = { running: false, timer: null, busy: false, retries: 0, note: '待机', noteKind: '', correctByStem: {}, _submitting: false, _lastAutoConfirmAt: 0 };
  // ===== 私有云题库与本地持久化内容库 =====
  function bankBase() { return cleanBaseUrl(CFG.bankURL); }
  function bankHeaders(extra, tokOverride) {
    const h = Object.assign({}, extra || {});
    const tok = (tokOverride != null ? tokOverride : (CFG.bankToken || '')).trim();
    if (tok) { h.Authorization = 'Bearer ' + tok; h['X-Bank-Token'] = tok; }
    return h;
  }
  function normalizeQType(qt) {
    const t = ('' + (qt || '')).trim();
    if (/多选/.test(t)) return '多选题';
    if (/单选/.test(t)) return '单选题';
    if (/判断/.test(t)) return '判断题';
    if (/填空/.test(t)) return '填空题';
    return t;
  }
  function cleanQuestionStem(raw) {
    let s = ('' + (raw || ''))
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&lt;|&gt;|&amp;/gi, (m) => ({ '&lt;': '<', '&gt;': '>', '&amp;': '&' }[m.toLowerCase()] || ' '))
      .replace(/尝试键盘方向键[，,]?\s*切换上下题吧/g, ' ')
      .replace(/(?:恭喜您[，,]?\s*答对了[!！]?|太遗憾[，,]?\s*答错了[!！]?|我的得分[：:]\s*\d+(?:\.\d+)?\s*分?|正确答案[：:][\s\S]*|答案解析[：:][\s\S]*)/g, ' ')
      .replace(/返回|随堂测验|结课测试|[\(（]\s*(?:单选题|多选题|判断题|填空题)\s*[\)）]|单选题|多选题|判断题|填空题|已答[:：]?\s*\d+\s*\/\s*\d+|剩余时间[：:]\s*[\d:：]+|满分[：:]\s*\d+(?:\.\d+)?\s*分|及格[：:]\s*\d+(?:\.\d+)?\s*分|交卷|下一题|上一题|上一讲|下一讲|存疑|收藏|标记|第\s*\d+\s*\/\s*\d+\s*题|[A-Z][\.、．](?=\s)|请输入答案/g, ' ')
      .replace(/[<>＜＞]/g, ' ');
    // 循环剥除开头随机题号("12、"/"1.")与孤立前导标点("、"),保留 802.11 / 192.168.1.1 等数字正文
    s = s.replace(/\s+/g, ' ').trim()
      .replace(/^\s*(?:\d{1,3}\s*(?:[、．]|\.(?!\d))\s*|[、．,，]+\s*)+/, '')
      .replace(/\s+([。？！；：，、])/g, '$1')
      .replace(/_{2,}/g, '___')
      // 方案A：剥除标点后的空括号；填空题剥除末尾冗余空括号；无标点槽位括号统一为全角（ ）（保留英文函数名如 encode()）
      .replace(/([。？！.?!])\s*(?:（\s*）|\(\s*\))\s*$/, '$1')
      .trim();
    if (/___/.test(s)) {
      s = s.replace(/\s*(?:（\s*）|\(\s+\))\s*$/, '').replace(/([\u4e00-\u9fa5])\s*\(\s*\)\s*$/, '$1');
    } else {
      s = s.replace(/\s*(?:（\s*）|\(\s+\))\s*$/, '（ ）').replace(/([\u4e00-\u9fa5])\s*\(\s*\)\s*$/, '$1（ ）');
    }
    return s.trim().slice(0, 600);
  }
  function cleanAnswerTexts(texts) {
    return (texts || []).map((t) => ('' + (t == null ? '' : t)).trim().slice(0, 500)).filter(Boolean);
  }
  function normalizeBankEntry(stem, qtype, texts, { requireStem = true } = {}) {
    const cleanStem = cleanQuestionStem(stem) || ('' + (stem || '')).trim();
    const sk = normStem(cleanStem);
    if (requireStem && (!cleanStem || !sk)) return { ok: false };
    const qt = normalizeQType(qtype);
    let clean = cleanAnswerTexts(texts);
    if (!clean.length) return { ok: false };
    if (qt === '判断题') {
      if (clean.length === 1) {
        if (/^(?:正确|对|√)$/i.test(clean[0])) clean = ['正确'];
        else if (/^(?:错误|错|×)$/i.test(clean[0])) clean = ['错误'];
      }
      if (clean.length !== 1 || (clean[0] !== '正确' && clean[0] !== '错误')) return { ok: false };
    } else if (qt === '单选题') {
      if (clean.length !== 1) return { ok: false };
    } else if (qt === '多选题') {
      if (clean.length < 2) return { ok: false };
    } else if (qt === '填空题') {
      const blanks = (cleanStem.match(/___/g) || []).length;
      if (blanks > 0 && clean.length !== blanks) return { ok: false };
    }
    const sig = answerTextsSig(clean, qt);
    if (!sig) return { ok: false };
    return { ok: true, stem: cleanStem, sk, qtype: qt, texts: clean, sig };
  }
  function answerTextsSig(texts, qtype) {
    const parts = cleanAnswerTexts(texts).map((t) => normStem(t)).filter(Boolean);
    if (!parts.length) return '';
    if (/填空/.test(qtype || '')) return parts.join('|');
    return [...new Set(parts)].sort().join('|');
  }
  function pruneAndSaveMap(mapObj, storageKey, maxSize = 3000) {
    try {
      const keys = Object.keys(mapObj);
      if (keys.length > maxSize) {
        keys.sort((a, b) => ((mapObj[a] && mapObj[a].ts) || (typeof mapObj[a] === 'number' ? mapObj[a] : 0)) - ((mapObj[b] && mapObj[b].ts) || (typeof mapObj[b] === 'number' ? mapObj[b] : 0)));
        keys.slice(0, keys.length - maxSize).forEach((k) => { delete mapObj[k]; });
      }
      GM_setValue(storageKey, JSON.stringify(mapObj));
    } catch (e) {}
  }
  function unpackKnownEntry(entry) {
    if (!entry) return [];
    if (Array.isArray(entry)) {
      const clean = cleanAnswerTexts(entry);
      return clean.length ? [{ qtype: '', texts: clean, sig: answerTextsSig(clean, ''), ts: 0 }] : [];
    }
    if (Array.isArray(entry.candidates)) {
      return entry.candidates.map((c) => {
        const clean = cleanAnswerTexts(c && c.texts);
        if (!clean.length) return null;
        const qt = normalizeQType((c && c.qtype) || entry.qtype || '');
        return { qtype: qt, texts: clean, sig: (c && c.sig) || answerTextsSig(clean, qt), ts: (c && c.ts) || entry.ts || 0 };
      }).filter(Boolean);
    }
    if (Array.isArray(entry.texts)) {
      const clean = cleanAnswerTexts(entry.texts);
      if (!clean.length) return [];
      const qt = normalizeQType(entry.qtype || '');
      return [{ qtype: qt, texts: clean, sig: answerTextsSig(clean, qt), ts: entry.ts || 0 }];
    }
    return [];
  }
  function knownGetCandidates(sk, qtype) {
    const key = normStem(sk) || ('' + (sk || ''));
    const out = [];
    const seen = new Set();
    const pushAll = (entry) => {
      unpackKnownEntry(entry).forEach((c) => {
        const ck = c.qtype + '|' + c.sig;
        if (!c.sig || seen.has(ck)) return;
        seen.add(ck);
        out.push(c);
      });
    };
    pushAll(STATE.correctByStem && STATE.correctByStem[key]);
    pushAll(KNOWN_BANK && KNOWN_BANK[key]);
    const qt = normalizeQType(qtype);
    if (qt && out.length > 1) {
      out.sort((a, b) => (b.qtype === qt ? 1 : 0) - (a.qtype === qt ? 1 : 0));
    }
    return out;
  }
  function knownGet(sk) {
    const cands = knownGetCandidates(sk);
    return cands.length ? cands[0].texts : null;
  }
  function knownSet(stem, qtype, texts) {
    const normEntry = normalizeBankEntry(stem, qtype, texts);
    if (!normEntry.ok) return false;
    const { stem: cleanStem, sk, qtype: qt, texts: clean, sig } = normEntry;
    const now = Date.now();
    STATE.correctByStem = STATE.correctByStem || {};
    const memCands = unpackKnownEntry(STATE.correctByStem[sk]);
    const diskCands = unpackKnownEntry(KNOWN_BANK && KNOWN_BANK[sk]);
    const merged = [];
    const seen = new Set();
    const addCand = (c) => {
      const k = (c.qtype || '') + '|' + c.sig;
      if (seen.has(k)) return;
      seen.add(k);
      merged.push(c);
    };
    diskCands.forEach(addCand);
    memCands.forEach(addCand);
    const exactHit = merged.find((c) => c.sig === sig && (!qt || !c.qtype || c.qtype === qt));
    if (exactHit) {
      let needUpgrade = false;
      if (qt && !exactHit.qtype) { exactHit.qtype = qt; needUpgrade = true; }
      STATE.correctByStem[sk] = { texts: clean, candidates: merged.slice(-6) };
      if (!needUpgrade && KNOWN_BANK[sk] && !Array.isArray(KNOWN_BANK[sk])) return false;
      KNOWN_BANK[sk] = { stem: cleanStem.slice(0, 600), qtype: qt || exactHit.qtype || '', texts: exactHit.texts, candidates: merged.slice(-6), ts: exactHit.ts || now };
      pruneAndSaveMap(KNOWN_BANK, KNOWN_K, 3000);
      return needUpgrade;
    }
    const nextCands = [...merged, { qtype: qt, texts: clean, sig, ts: now }].slice(-6);
    STATE.correctByStem[sk] = { texts: clean, candidates: nextCands };
    KNOWN_BANK[sk] = { stem: cleanStem.slice(0, 600), qtype: qt || (nextCands[0] && nextCands[0].qtype) || '', texts: clean, candidates: nextCands, ts: now };
    pruneAndSaveMap(KNOWN_BANK, KNOWN_K, 3000);
    return true;
  }
  function repairKnownBankStems() {
    if (!KNOWN_BANK || typeof KNOWN_BANK !== 'object') return 0;
    const keys = Object.keys(KNOWN_BANK);
    if (!keys.length) return 0;
    let changed = false;
    let repaired = 0;
    const nextMap = {};
    keys.forEach((oldKey) => {
      const entry = KNOWN_BANK[oldKey];
      const rawStem = entry && !Array.isArray(entry) && typeof entry.stem === 'string' ? entry.stem : '';
      const cleanedStem = rawStem ? (cleanQuestionStem(rawStem) || rawStem.trim()) : '';
      const targetKey = cleanedStem ? (normStem(cleanedStem) || oldKey) : oldKey;
      const cands = unpackKnownEntry(entry);
      if (!cands.length) { changed = true; return; }
      if (rawStem && cleanedStem !== rawStem) { changed = true; repaired++; }
      if (targetKey !== oldKey) changed = true;
      const prev = nextMap[targetKey];
      const merged = [];
      const seen = new Set();
      const pushCand = (c) => {
        const chk = normalizeBankEntry(cleanedStem || '', c.qtype || (entry && entry.qtype) || '', c.texts, { requireStem: false });
        if (!chk.ok) { changed = true; return; }
        if (chk.qtype !== (c.qtype || '') || chk.texts.length !== c.texts.length || chk.texts.some((v, idx) => v !== c.texts[idx])) changed = true;
        const k = chk.qtype + '|' + chk.sig;
        if (seen.has(k)) { changed = true; return; }
        seen.add(k);
        merged.push({ qtype: chk.qtype, texts: chk.texts, sig: chk.sig, ts: c.ts || 0 });
      };
      unpackKnownEntry(prev).forEach(pushCand);
      cands.forEach(pushCand);
      if (!merged.length) { changed = true; return; }
      const latest = merged[merged.length - 1];
      const prevStem = prev && !Array.isArray(prev) && prev.stem ? prev.stem : '';
      const finalStem = (cleanedStem || prevStem || '').slice(0, 600);
      const prevTs = prev && !Array.isArray(prev) ? (+prev.ts || 0) : 0;
      const curTs = entry && !Array.isArray(entry) ? (+entry.ts || 0) : 0;
      nextMap[targetKey] = {
        stem: finalStem,
        qtype: latest.qtype || (prev && prev.qtype) || (entry && entry.qtype) || '',
        texts: latest.texts,
        candidates: merged.slice(-6),
        ts: Math.max(prevTs, curTs, latest.ts || 0),
      };
    });
    if (changed) {
      keys.forEach((k) => { delete KNOWN_BANK[k]; });
      Object.assign(KNOWN_BANK, nextMap);
      pruneAndSaveMap(KNOWN_BANK, KNOWN_K, 3000);
    }
    return repaired;
  }
  repairKnownBankStems();
  function syncItemKey(base, stem, qtype, texts) {
    const b = cleanBaseUrl(base);
    const cleanStem = cleanQuestionStem(stem) || ('' + (stem || '')).trim();
    const ns = normStem(cleanStem);
    const qt = normalizeQType(qtype);
    const sig = answerTextsSig(texts, qt);
    if (!b || !ns || !sig) return '';
    return `${b}|${ns}|${qt}|${sig}`;
  }
  function markSyncedItems(base, items) {
    const now = Date.now();
    let changed = false;
    (items || []).forEach((it) => {
      if (!it) return;
      const k = it._syncKey || syncItemKey(base, it.stem, it.qtype, it.texts);
      if (!k || SYNCED_BANK[k]) return;
      SYNCED_BANK[k] = now;
      changed = true;
    });
    if (changed) pruneAndSaveMap(SYNCED_BANK, SYNC_K, 3000);
  }
  function filterUnsyncedItems(base, items) {
    const pending = [];
    const seen = new Set();
    let deduped = 0;
    (items || []).forEach((it) => {
      if (!it || !it.stem) return;
      const normEntry = normalizeBankEntry(it.stem, it.qtype || '', it.texts);
      if (!normEntry.ok) return;
      const k = syncItemKey(base, normEntry.stem, normEntry.qtype, normEntry.texts);
      if (!k) return;
      if (seen.has(k) || SYNCED_BANK[k]) { deduped++; return; }
      seen.add(k);
      pending.push({ stem: normEntry.stem.slice(0, 1000), qtype: normEntry.qtype, texts: normEntry.texts, _syncKey: k });
    });
    return { pending, deduped };
  }
  function bankRemoteSearchAll(stem, type) { // 模糊搜索私有云题库,返回候选列表 [{texts, qtype}]
    const base = bankBase();
    const qStem = cleanQuestionStem(stem) || ('' + (stem || '')).trim();
    if (!base || !qStem) return Promise.resolve(null);
    return new Promise((resolve) => {
      try {
        GM_xmlhttpRequest({
          method: 'GET', url: base + '/search?q=' + encodeURIComponent(qStem.slice(0, 400)) + (type ? '&type=' + encodeURIComponent(normalizeQType(type)) : ''),
          headers: bankHeaders(), timeout: 4000,
          onload: (r) => {
            try {
              if (r.status >= 400) return resolve(null);
              const d = JSON.parse(r.responseText);
              if (d && Array.isArray(d.candidates) && d.candidates.length) {
                const list = d.candidates.map((c) => ({ texts: cleanAnswerTexts(c && c.texts), qtype: normalizeQType((c && c.qtype) || '') })).filter((c) => c.texts.length);
                return resolve(list.length ? list : null);
              }
              if (d && Array.isArray(d.texts) && d.texts.length) {
                return resolve([{ texts: cleanAnswerTexts(d.texts), qtype: normalizeQType(d.qtype || '') }]);
              }
              resolve(null);
            } catch (e) { resolve(null); }
          },
          onerror: () => resolve(null), ontimeout: () => resolve(null), onabort: () => resolve(null),
        });
      } catch (e) { resolve(null); }
    });
  }
  function bankRemoteSearch(stem, type) { // 向后兼容:返回首选正确选项内容数组
    return bankRemoteSearchAll(stem, type).then((cands) => (cands && cands[0] && cands[0].texts) || null);
  }
  function bankRemoteAddBatch(items) { // 批量增量同步私有云题库(客户端批内自去重 + 已同步过滤)
    const base = bankBase();
    if (!base) return Promise.resolve({ skipped: true, sent: 0, deduped: 0 });
    const { pending, deduped } = filterUnsyncedItems(base, items);
    if (!pending.length) return Promise.resolve({ skipped: true, sent: 0, deduped });
    const payload = pending.map(({ stem, qtype, texts }) => ({ stem, qtype, texts }));
    return new Promise((resolve) => {
      try {
        let settled = false;
        const done = (res) => { if (!settled) { settled = true; resolve(res); } };
        const guardTimer = setTimeout(() => done({ skipped: false, sent: 0, deduped, timeout: true }), 6500);
        GM_xmlhttpRequest({
          method: 'POST', url: base + '/add', headers: bankHeaders({ 'Content-Type': 'application/json' }),
          data: JSON.stringify({ items: payload }), timeout: 6000,
          onload: (r) => {
            clearTimeout(guardTimer);
            let ok = r && r.status >= 200 && r.status < 300;
            try { const d = JSON.parse((r && r.responseText) || '{}'); if (d && d.ok === false) ok = false; } catch (e) {}
            if (ok) markSyncedItems(base, pending);
            done({ skipped: false, ok, sent: ok ? payload.length : 0, deduped });
          },
          onerror: () => { clearTimeout(guardTimer); done({ skipped: false, ok: false, sent: 0, deduped }); },
          ontimeout: () => { clearTimeout(guardTimer); done({ skipped: false, ok: false, sent: 0, deduped }); },
          onabort: () => { clearTimeout(guardTimer); done({ skipped: false, ok: false, sent: 0, deduped }); },
        });
      } catch (e) { resolve({ skipped: false, ok: false, sent: 0, deduped }); }
    });
  }
  function bankTestConn(url, tok) {
    const base = cleanBaseUrl(url);
    if (!base) return Promise.resolve({ ok: false, err: '未填写私有题库 URL' });
    return new Promise((resolve) => {
      try {
        GM_xmlhttpRequest({
          method: 'GET', url: base + '/stats', headers: bankHeaders({}, tok), timeout: 5000,
          onload: (r) => {
            if (r.status === 401 || r.status === 403) return resolve({ ok: false, status: r.status, err: 'Token 无效或被拒(HTTP ' + r.status + ')' });
            if (r.status >= 400) return resolve({ ok: false, status: r.status, err: 'HTTP ' + r.status });
            try {
              const d = JSON.parse(r.responseText || '{}');
              if (typeof d.rows === 'number' || typeof d.stems === 'number') return resolve({ ok: true, stems: d.stems || 0, rows: d.rows || 0 });
              resolve({ ok: false, err: '返回格式异常' });
            } catch (e) { resolve({ ok: false, err: '解析返回失败' }); }
          },
          onerror: () => resolve({ ok: false, err: '网络错误(检查地址/HTTPS/Tampermonkey跨域允许)' }),
          ontimeout: () => resolve({ ok: false, err: '连接超时' }),
          onabort: () => resolve({ ok: false, err: '已中止' }),
        });
      } catch (e) { resolve({ ok: false, err: e.message }); }
    });
  }
  function bankReqJson(method, url, headers, bodyObj, timeoutMs = 8000) {
    return new Promise((resolve) => {
      try {
        let settled = false;
        const done = (res) => { if (!settled) { settled = true; resolve(res); } };
        const timer = setTimeout(() => done({ ok: false, status: 0, err: '请求超时' }), timeoutMs + 500);
        GM_xmlhttpRequest({
          method, url,
          headers: Object.assign({}, headers || {}, bodyObj != null ? { 'Content-Type': 'application/json' } : {}),
          data: bodyObj != null ? JSON.stringify(bodyObj) : undefined,
          timeout: timeoutMs,
          onload: (r) => {
            clearTimeout(timer);
            let data = null;
            try { data = JSON.parse((r && r.responseText) || '{}'); } catch (e) {}
            const ok = !!(r && r.status >= 200 && r.status < 300 && !(data && data.ok === false));
            done({ ok, status: (r && r.status) || 0, data });
          },
          onerror: () => { clearTimeout(timer); done({ ok: false, status: 0, err: '网络错误' }); },
          ontimeout: () => { clearTimeout(timer); done({ ok: false, status: 0, err: '请求超时' }); },
          onabort: () => { clearTimeout(timer); done({ ok: false, status: 0, err: '已中止' }); },
        });
      } catch (e) { resolve({ ok: false, status: 0, err: e && e.message }); }
    });
  }
  // 安全清理私有云数据库中的历史脏题干（前导顿号/题号/括注）与合并重复：先增/改再核验删除
  async function bankRepairRemoteStems() {
    const base = bankBase();
    if (!base) return { ok: false, reason: 'no_bank_url' };
    const hdr = bankHeaders();
    const exp1 = await bankReqJson('GET', base + '/export', hdr, null, 12000);
    if (!exp1.ok || !exp1.data || !Array.isArray(exp1.data.items)) {
      return { ok: false, status: exp1.status, reason: exp1.err || 'export_failed' };
    }
    const items = exp1.data.items;
    const itemKey = (it) => {
      const cs = cleanQuestionStem(it.stem) || ('' + (it.stem || '')).trim();
      const qt = normalizeQType(it.qtype || '');
      const sig = answerTextsSig(it.texts, qt);
      return cs && sig ? `${normStem(cs)}|${qt}|${sig}` : '';
    };
    const isDirty = (it) => {
      const cs = cleanQuestionStem(it.stem) || ('' + (it.stem || '')).trim();
      const qt = normalizeQType(it.qtype || '');
      return !!(cs && (cs !== (it.stem || '') || qt !== (it.qtype || '')));
    };
    const dirty = items.filter(isDirty);
    if (!dirty.length) return { ok: true, beforeTotal: items.length, afterTotal: items.length, dirty: 0, deleted: 0, readded: 0, remainingDirty: 0 };

    const cleanPayloads = [];
    const seen = new Set();
    dirty.forEach((it) => {
      const cs = cleanQuestionStem(it.stem) || ('' + (it.stem || '')).trim();
      const qt = normalizeQType(it.qtype || '');
      const cleanTexts = cleanAnswerTexts(it.texts);
      const k = itemKey({ stem: cs, qtype: qt, texts: cleanTexts });
      if (!k || seen.has(k)) return;
      seen.add(k);
      cleanPayloads.push({ stem: cs.slice(0, 1000), qtype: qt, texts: cleanTexts });
    });
    for (let i = 0; i < cleanPayloads.length; i += 50) {
      const rAdd = await bankReqJson('POST', base + '/add', hdr, { items: cleanPayloads.slice(i, i + 50) }, 12000);
      if (!rAdd.ok) return { ok: false, status: rAdd.status, reason: rAdd.err || 'add_failed' };
    }

    const exp2 = await bankReqJson('GET', base + '/export', hdr, null, 12000);
    if (!exp2.ok || !exp2.data || !Array.isArray(exp2.data.items)) {
      return { ok: false, status: exp2.status, reason: 'verify_export_failed' };
    }
    const items2 = exp2.data.items;
    const cleanByKey = new Map();
    items2.forEach((it) => {
      if (!isDirty(it)) {
        const k = itemKey(it);
        if (k) cleanByKey.set(k, it);
      }
    });
    const stillDirty = items2.filter(isDirty);
    let deleted = 0;
    let readded = 0;
    for (const it of stillDirty) {
      const cs = cleanQuestionStem(it.stem) || ('' + (it.stem || '')).trim();
      const qt = normalizeQType(it.qtype || '');
      const cleanTexts = cleanAnswerTexts(it.texts);
      const k = itemKey({ stem: cs, qtype: qt, texts: cleanTexts });
      if (!k) continue;
      const delRes = await bankReqJson('POST', base + '/del', hdr, { id: it.id }, 8000);
      if (!delRes.ok) return { ok: false, status: delRes.status, deleted, readded, reason: 'del_failed' };
      deleted++;
      if (!cleanByKey.has(k)) {
        const addRes = await bankReqJson('POST', base + '/add', hdr, { items: [{ stem: cs.slice(0, 1000), qtype: qt, texts: cleanTexts }] }, 8000);
        if (!addRes.ok) return { ok: false, status: addRes.status, deleted, readded, reason: 'readd_failed' };
        readded++;
        cleanByKey.set(k, { stem: cs, qtype: qt, texts: cleanTexts });
      }
    }
    const finalRes = (deleted || readded) ? await bankReqJson('GET', base + '/export', hdr, null, 12000) : exp2;
    const finalItems = (finalRes.ok && finalRes.data && finalRes.data.items) || [];
    const remainingDirty = finalItems.filter(isDirty).length;
    return {
      ok: remainingDirty === 0,
      beforeTotal: items.length,
      afterTotal: finalItems.length,
      dirty: dirty.length,
      deleted,
      readded,
      remainingDirty,
    };
  }
  // 把"正确选项内容"在【当前题】里按内容匹配出对应字母(防选项乱序);精确归一化优先 + 高重叠子串兜底
  function lettersFromTexts(qd, texts) {
    const wantN = (texts || []).map((t) => normStem(t)).filter((s) => s.length >= 1);
    if (!wantN.length || !qd || !qd.options) return [];
    const out = [];
    qd.options.forEach((o) => {
      const on = normStem(o.text || ''); if (!on) return;
      const hit = wantN.some((wn) => wn === on || (Math.min(wn.length, on.length) >= 4 && (wn.indexOf(on) >= 0 || on.indexOf(wn) >= 0) && Math.min(wn.length, on.length) / Math.max(wn.length, on.length) >= 0.8));
      if (hit) out.push(o.letter);
    });
    return [...new Set(out)];
  }
  // 多候选精确匹配:多选题/多文本答案须每个答案文本均在当前选项命中，避免同题干不同选项错配
  function matchChoiceTexts(qd, texts) {
    const ls = lettersFromTexts(qd, texts);
    if (!ls.length) return [];
    const needCnt = new Set((texts || []).map((t) => normStem(t)).filter(Boolean)).size;
    if (needCnt > 1 && ls.length < needCnt) return [];
    return ls;
  }
  function setNote(s, kind) { STATE.note = s; STATE.noteKind = kind || ''; log(s); pushState(); }
  function clickReal(el) {
    if (!el) return false;
    try {
      // label 内含未禁用控件时直接作用于内部控件:一次触发 .checked/change 并冒泡一次 click 到 label,避免 label.click() 转发造成二次 @click
      let target = el;
      if (el.tagName === 'LABEL') {
        const innerCtrl = el.control || (typeof el.querySelector === 'function' ? el.querySelector('input:not([disabled]),select:not([disabled]),textarea:not([disabled])') : null);
        if (innerCtrl && !innerCtrl.disabled) target = innerCtrl;
      }
      const doc = target.ownerDocument || document;
      const targetWin = (doc && doc !== document && doc.defaultView) ? doc.defaultView : (W || (doc && doc.defaultView) || window);
      const opts = { bubbles: true, cancelable: true, view: targetWin, buttons: 1 };
      ['pointerdown', 'mousedown', 'pointerup', 'mouseup'].forEach((t) => {
        try {
          if (/^pointer/.test(t) && typeof targetWin.PointerEvent !== 'undefined') {
            target.dispatchEvent(new targetWin.PointerEvent(t, opts));
          } else {
            target.dispatchEvent(new targetWin.MouseEvent(t, opts));
          }
        } catch (e) {}
      });
      if (typeof target.click === 'function') {
        target.click();
      } else {
        target.dispatchEvent(new targetWin.MouseEvent('click', opts));
      }
      return true;
    } catch (e) {
      try { if (typeof el.click === 'function') el.click(); return true; } catch (err) { return false; }
    }
  }

  function clickTargetAndParent(el) {
    if (!el) return false;
    clickReal(el);
    if (el.parentElement && el.parentElement !== el.ownerDocument.body) {
      clickReal(el.parentElement);
      if (el.parentElement.parentElement && el.parentElement.parentElement !== el.ownerDocument.body) {
        clickReal(el.parentElement.parentElement);
      }
    }
    return true;
  }
  function findByText(re, tags) { return qa(tags || 'div,span,button,a,p,li').find((el) => vis(el) && !isTaokeUiEl(el) && el.children.length <= 1 && re.test((el.innerText || el.textContent || '').trim())); }

  function isElHidden(el) {
    let p = el, d = 0;
    while (p && p.nodeType === 1 && d++ < 6) {
      try {
        const cs = (p.ownerDocument.defaultView || W).getComputedStyle(p);
        if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) return true;
      } catch (e) {}
      p = p.parentElement;
    }
    return false;
  }
  function findVideos() {
    const list = qa('video').filter((v) => v instanceof HTMLMediaElement);
    qa('iframe').forEach((f) => {
      try {
        if (/edm3client/i.test(f.src || '')) return;
        const fd = f.contentDocument || (f.contentWindow && f.contentWindow.document);
        if (fd) list.push(...[...fd.querySelectorAll('video')].filter((v) => v instanceof HTMLMediaElement || (v && typeof v.play === 'function' && 'duration' in v)));
      } catch (e) {}
    });
    const score = (v) => (!isElHidden(v) ? 4 : 0) + (vis(v) ? 2 : 0) + (v.duration && isFinite(v.duration) && v.duration > 0 ? 2 : 0) + (v.readyState > 0 ? 1 : 0);
    return list.sort((a, b) => score(b) - score(a));
  }
  const _seekAt = new WeakMap();
  function seekToNearEnd(v) {
    if (!v || !CFG.videoFast) return false;
    const dur = v.duration;
    if (!dur || !isFinite(dur) || dur <= 1 || v.readyState < 1 || v.seeking) return false;
    if (v.currentTime >= dur - 1.5) return false;
    const now = Date.now(), last = _seekAt.get(v) || 0;
    if (now - last < 3000) return false; // 留足缓冲时间，防止每秒重复 seek 打断播放器加载流
    _seekAt.set(v, now);
    try {
      v.currentTime = Math.max(0, dur - 0.5);
      v.dispatchEvent(new Event('timeupdate'));
      v.dispatchEvent(new Event('seeked'));
      return true;
    } catch (e) { return false; }
  }
  function driveVideo(v) {
    if (CFG.mute) v.muted = true;
    if (CFG.videoFast) {
      seekToNearEnd(v);
    } else if (Math.abs(v.playbackRate - CFG.rate) > 0.01) {
      try { v.playbackRate = CFG.rate; } catch (e) {}
    }
    if (v.paused && !v.ended && v.readyState >= 2) { const p = v.play(); if (p && p.catch) p.catch(() => {}); }
  }

  function getCurrentNodeEl() {
    return q('.tree-node-content.is-current') ||
      q('.el-tree-node.is-current > .el-tree-node__content') ||
      q('.el-tree-node.is-current .tree-node-content') ||
      q('[class*="tree-node-content"][class*="current"]') ||
      q('[class*="catalog-item"][class*="active"]') ||
      q('.tree-node-content.active, .tree-node-content.current, .tree-node-content.selected');
  }

  function cleanNodeText(el) {
    return el ? (el.innerText || el.textContent || '').trim().replace(/\s+/g, ' ') : '';
  }

  function currentNodeText() {
    const c = getCurrentNodeEl();
    if (c) {
      const cand = qa('[class*="title"], [class*="text"], [class*="name"], [class*="label"]', c)
        .map(cleanNodeText)
        .find(Boolean);
      if (cand) return cand;
      const selfTxt = cleanNodeText(c);
      if (selfTxt) return selfTxt;
    }
    const headerTitle = q('.header-title, .course-title, .lesson-title, [class*="section-title"], .video-title');
    return cleanNodeText(headerTitle);
  }

  function isLeafDone(n) {
    if (!n) return false;
    const icon = n.querySelector('i.anticon-check, .anticon-check, [class*="anticon-check"], .el-icon-check, .icon-check');
    if (icon && !isElHidden(icon)) return true;
    const uses = qa('use', n);
    return uses.some((u) => {
      const ref = u.getAttribute('xlink:href') || u.getAttribute('href') || '';
      return /check|finish|done/i.test(ref) && !/unfinish|undone|uncheck/i.test(ref) && !isElHidden(u);
    });
  }

  function currentNodeDone() {
    const c = getCurrentNodeEl();
    return !!(c && isLeafDone(c));
  }

  function nodeIconRef(n) {
    const hi = n.querySelector('.header-icon use, use');
    return hi ? (hi.getAttribute('xlink:href') || hi.getAttribute('href') || '') : '';
  }

  function isExamNode(n) {
    return /icon-catalog-exam/.test(nodeIconRef(n)) || /结课测试|期末|结业考试/.test((n.innerText || n.textContent || '').trim());
  }

  // 判定章节文件夹节点（如「实验」）：有展开箭头或紧邻子节点容器，且自身无具体内容类型图标（#icon-catalog-*）
  function isFolderNode(n) {
    if (!n) return false;
    if (/icon-catalog-/i.test(nodeIconRef(n))) return false;
    if (n.querySelector('.anticon-caret-right, .anticon-caret-down, .el-tree-node__expand-icon:not(.is-leaf), .ant-tree-switcher_open, .ant-tree-switcher_close')) return true;
    const sib = n.nextElementSibling;
    if (sib && /children|sub/i.test(sib.className || '') && sib.querySelector('.tree-node-content, .el-tree-node__content, [class*="tree-node-content"], [class*="catalog-item"]')) return true;
    return false;
  }

  // 展开所有折叠章节（兼容 Element / AntD 及华为新版 .tree-node + .anticon-caret-right 结构）
  function expandAllFolders() {
    qa('.el-tree-node__expand-icon:not(.expanded), .ant-tree-switcher_close, [class*="switcher"][class*="close"], [class*="collapsed"]').forEach((switcher) => {
      if (vis(switcher)) clickReal(switcher);
    });
    qa('.tree-node-content, .el-tree-node__content').forEach((n) => {
      if (!vis(n) || !isFolderNode(n)) return;
      const wrap = (typeof n.closest === 'function' && n.closest('.tree-node, .el-tree-node')) || n.parentElement;
      const ch = wrap && wrap.querySelector('.tree-node-children, .el-tree-node__children');
      const caret = n.querySelector('.anticon-caret-right');
      const st = caret && (caret.getAttribute('style') || '');
      if (ch && !ch.classList.contains('is-expanded') && !/rotate\(90deg\)/i.test(st)) {
        if (isElHidden(ch) || caret) clickReal(n);
      }
    });
  }

  function notifyCourseDone() {
    const now = Date.now();
    if (now - (STATE._courseDoneSentAt || 0) < 4000) return;
    STATE._courseDoneSentAt = now;
    STATE._courseFinished = true;
    setNote('本门课程已全部完成 ✓', 'ok');
    if (!IS_TOP) {
      try { window.parent.postMessage({ __taoke: 'courseDone', __sxz: 'courseDone', url: location.href }, '*'); } catch (e) {}
    } else if (typeof advanceExperCourse === 'function' && hasExperBar()) {
      advanceExperCourse();
    } else {
      stop(true);
    }
  }

  // 查找平台原生的「下一讲」/「下一小节」按钮（归约到可点击按钮载体，避免内部 span 与外层 button 重复触发）
  function findPlatformNextBtn() {
    const selectors = [
      '.next-btn', '.btn-next', '[class*="next-btn"]', '[class*="next-lesson"]', '[class*="next-section"]',
      'button[class*="next"]', 'a[class*="next"]', '[title*="下一讲"]', '[title*="下一节"]', '[aria-label*="下一讲"]'
    ];
    for (const sel of selectors) {
      const btn = q(sel);
      if (btn && vis(btn) && !/上一|prev/i.test((btn.className || '') + (btn.innerText || btn.textContent || ''))) {
        return btn.closest('button, a, [role="button"]') || btn;
      }
    }
    const textBtn = qa('button, a, [class*="btn"], span, div').find((el) => {
      if (!vis(el) || el.children.length > 2) return false;
      const t = (el.innerText || el.textContent || '').replace(/\s+/g, '');
      return /^(下一讲|下一节|下一小节|学习下一讲|学习下一节)$/.test(t);
    });
    return textBtn ? (textBtn.closest('button, a, [role="button"]') || textBtn) : null;
  }

  // 等待目录小节文本变化并更新推进状态
  async function waitNodeSwitch(before, intervalMs, maxTries, onStep) {
    for (let i = 0; i < maxTries && !STATE.quizAbort; i++) {
      await sleep(intervalMs);
      autoEvaluate();
      autoConfirm();
      const now = currentNodeText();
      if (now && now !== before) {
        STATE._lastAdvanceAt = Date.now();
        STATE._endAt = 0;
        setNote('已切到「' + now + '」', 'ok');
        return true;
      }
      if (onStep) onStep(i);
    }
    return false;
  }

  // 精确推进下一讲：优先目录树定位固定节点（幂等、不跨章乱跳、不连跳），兜底单次点击平台原生「下一讲」按钮
  async function advance() {
    if (STATE._advancing) return false;
    if (Date.now() - (STATE._lastAdvanceAt || 0) < 2000) return false;
    STATE._advancing = true;
    try {
      autoEvaluate();
      autoConfirm();
      await sleep(250);

      const before = currentNodeText();
      log('准备切入下一讲，当前小节:', before);

      // 策略 A：展开折叠大章并按目录树精确点击下一个目标节点（过滤章节文件夹，优先向后，末尾再回扫补漏）
      expandAllFolders();
      await sleep(300);

      const nodes = qa('.tree-node-content, .el-tree-node__content, [class*="tree-node-content"], [class*="catalog-item"]');
      const curEl = getCurrentNodeEl();
      let curIdx = curEl ? nodes.indexOf(curEl) : -1;
      if (curIdx < 0) {
        curIdx = nodes.findIndex((n) => {
          if (/is-current|active|current|selected/.test(n.className || '')) return true;
          const p = n.parentElement;
          return p && /is-current|active|current|selected/.test(p.className || '');
        });
      }
      if (curIdx < 0 && before) {
        const cn = before.slice(0, 8);
        curIdx = nodes.findIndex((n) => cleanNodeText(n).indexOf(cn) >= 0);
      }

      const classifyNode = (n) => {
        if (isFolderNode(n)) return 'folder';
        const ref = nodeIconRef(n), txt = cleanNodeText(n);
        if (isExamNode(n)) return 'exam';
        if (/icon-catalog-quiz/.test(ref) || /随堂测验|测验/.test(txt)) return 'quiz';
        if (/icon-catalog-(video|edm|document|courseware|file|pdf|article|doc|image|pic|graphic)/.test(ref) ||
          /课件|资料|文档|图文|实验|指南|手册|简介|阅读|PPT|PDF/i.test(txt) ||
          n.querySelector('.header-icon')) return 'content';
        return 'other';
      };

      let targetIdx = -1, examStop = false;
      for (let i = curIdx + 1; i < nodes.length; i++) {
        const n = nodes[i], kind = classifyNode(n);
        if (kind === 'exam') {
          if (CFG.autoFinalTest && !isLeafDone(n)) { targetIdx = i; break; }
          examStop = true;
          break;
        }
        if (kind !== 'quiz' && kind !== 'content') continue;
        if (kind === 'content' && isLeafDone(n)) continue;
        targetIdx = i;
        break;
      }

      // 若后面无待学小节且非考试阻断，从头回扫一次前面可能漏勾的内容叶子节点（同一节最多补扫 1 次防死循环）
      if (targetIdx < 0 && !examStop && curIdx > 0) {
        STATE._rescanSeen = STATE._rescanSeen || {};
        for (let i = 0; i < curIdx; i++) {
          const n = nodes[i];
          const rescanKey = i + ':' + cleanNodeText(n);
          if (classifyNode(n) === 'content' && !isLeafDone(n) && !STATE._rescanSeen[rescanKey]) {
            STATE._rescanSeen[rescanKey] = 1;
            targetIdx = i;
            break;
          }
        }
      }

      if (targetIdx >= 0) {
        const targetNode = nodes[targetIdx];
        const label = cleanNodeText(targetNode).slice(0, 18);
        log('→ 目录树命中下一节:', label);
        setNote('跳转下一讲: ' + label, 'busy');
        clickReal(targetNode);
        // 若初次点容器未响应，补点一次内部文字节点（点同一节点仍为幂等操作）
        if (await waitNodeSwitch(before, 350, 10, (i) => {
          if (i === 3) {
            const innerTextEl = targetNode.querySelector('[class*="title"], [class*="text"], [class*="name"], [class*="label"]');
            if (innerTextEl) clickReal(innerTextEl);
          }
        })) return true;
      }

      if (targetIdx < 0 && examStop) {
        setNote('遇到结课测试(请手动参加) → 暂停', 'ok');
        stop(true);
        return false;
      }

      const contentLeaves = nodes.filter((n) => classifyNode(n) === 'content');
      const allContentDone = contentLeaves.length > 0 && contentLeaves.every(isLeafDone);

      // 目录内容小节已全部完成且无待学节/测验时直接结束本课，避免点击平台「下一讲」重游已打勾小节
      if (allContentDone && targetIdx < 0) {
        notifyCourseDone();
        return false;
      }

      // 策略 B：目录节点未命中或未响应时，兜底严格单次点击平台原生「下一讲」按钮（绝不连点或穿透父级）
      const platformNext = findPlatformNextBtn();
      if (platformNext) {
        log('命中平台原生下一讲按钮，执行单次点击');
        setNote('点击平台「下一讲」…', 'busy');
        clickReal(platformNext);
        STATE._lastAdvanceAt = Date.now();
        const switched = await waitNodeSwitch(before, 400, 12);
        if (switched || !nodes.length) return true;
      }

      if (nodes.length > 0 && targetIdx < 0) {
        notifyCourseDone();
        return false;
      }
      setNote('所有小节已刷完或等待切换…', 'busy');
      return false;
    } finally {
      STATE._advancing = false;
    }
  }

  // 类型判定:结合目录当前节点图标与名称、页面实际 DOM。优先判测验/考试/文档,避免非视频被误当成视频卡死。
  function detectType() {
    const cur = currentNodeText();
    if (!cur) {
      // 无目录节点文本时，若主区域媒体/测验/课件已明确渲染就绪，直接识别类型，避免误卡在「页面加载中…」
      if (findVideos().some((v) => !isElHidden(v) && (v.readyState > 0 || (v.duration && isFinite(v.duration) && v.duration > 0) || v.currentSrc || v.src))) return 'video';
      const tn = q('.type-name');
      if (tn && !isElHidden(tn) && (q('.option-list-item') || q('.test-content'))) return 'quiz';
      const docEl = q('.content-document') || q('.courseware-wrapper') || q('iframe[src*="edm3client"]');
      if (docEl && !isElHidden(docEl)) return 'courseware';
      return 'loading';
    }
    if (/结课测试|期末|结业考试/.test(cur)) return CFG.autoFinalTest ? 'quiz' : 'final';
    const currNode = getCurrentNodeEl();
    const ref = currNode ? nodeIconRef(currNode) : '';
    if (/icon-catalog-(edm|document|courseware|file|pdf|article|doc|image|pic|graphic)/.test(ref)) return 'courseware';
    if (/icon-catalog-quiz/.test(ref)) return 'quiz';
    if (/icon-catalog-video/.test(ref)) return 'video';
    if (/课件|资料|文档|图文|实验|指南|手册|简介|阅读|PPT|PDF|word/i.test(cur)) return 'courseware';
    if (/随堂测验|测验/.test(cur)) return 'quiz';
    if (q('.content-document') || q('.courseware-wrapper') || q('iframe[src*="edm3client"]') || (q('iframe') && !findVideos().length)) return 'courseware';
    return 'video'; // 其余小节默认为视频
  }

  /* ---------- AI ---------- */
  /** 校验并解析用户自定义请求体参数 (JSON 对象)，空串返回 { ok: true, data: null }。 */
  function parseExtraBody(raw) {
    const txt = (raw == null ? '' : '' + raw).trim();
    if (!txt) return { ok: true, data: null };
    try {
      const obj = JSON.parse(txt);
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
        return { ok: false, err: '自定义请求体参数必须为 JSON 对象 {...}' };
      }
      return { ok: true, data: obj };
    } catch (e) {
      return { ok: false, err: '自定义参数 JSON 格式错误: ' + e.message };
    }
  }
  function callLLM(messages, opts) {
    opts = opts || {};
    const base = apiBase(), key = apiKey(), model = opts.model || apiModel();
    if (!base) return Promise.reject(new Error('未配置 API Base URL'));
    if (!key) return Promise.reject(new Error('未配置 API Key(点设置填写)'));
    if (!model) return Promise.reject(new Error('未配置模型(点设置填写或刷新模型)'));
    const extraRes = parseExtraBody(opts.extraBody !== undefined ? opts.extraBody : CFG.customExtraBody);
    if (!extraRes.ok) return Promise.reject(new Error(extraRes.err));
    const payload = { model, messages, stream: false, temperature: 0, max_tokens: opts.maxTokens || 2048 };
    if (extraRes.data) {
      Object.assign(payload, extraRes.data);
      payload.messages = messages; // 保护核心消息结构与非流式解析约定
      payload.stream = false;
    }
    return new Promise((resolve, reject) => {
      STATE._xhr = GM_xmlhttpRequest({
        method: 'POST', url: base + '/chat/completions', data: JSON.stringify(payload), responseType: 'text',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key }, timeout: 60000,
        onload: (r) => {
          STATE._xhr = null;
          let d = null;
          try { d = JSON.parse(r.responseText); }
          catch (e) { const m = (r.responseText || '').match(/\{[\s\S]*\}/); if (m) { try { d = JSON.parse(m[0]); } catch (e2) {} } } // 容错:从噪声里截取 JSON
          if (!d) {
            return reject(new Error(r.status >= 400 ? `HTTP ${r.status}` : ('解析失败:' + (r.responseText || '(空)').slice(0, 100))));
          }
          if (d.error) {
            const msg = typeof d.error === 'string' ? d.error : (d.error.message || JSON.stringify(d.error));
            return reject(new Error((r.status ? `HTTP ${r.status}: ` : '') + ('' + (msg || '接口报错')).slice(0, 80)));
          }
          const ch = d.choices && d.choices[0];
          const c = ch && ch.message && ch.message.content;
          const finishReason = ch && ch.finish_reason;
          const hasReasoning = !!(ch && ch.message && (ch.message.reasoning || ch.message.reasoning_content));
          if (c == null || ('' + c).trim() === '') {
            let reason = '返回空内容';
            if (finishReason === 'length') reason = hasReasoning ? '思考耗尽Token截断' : '输出超限截断(length)';
            else if (r.status >= 400) reason = `HTTP ${r.status}`;
            const err = new Error(reason);
            err.isLengthTruncated = finishReason === 'length';
            err.hasCustomMax = !!(extraRes.data && extraRes.data.max_tokens != null);
            return reject(err);
          }
          resolve(('' + c).trim());
        },
        onerror: () => { STATE._xhr = null; reject(new Error('网络错误(检查跨域允许/Key/BaseURL)')); },
        ontimeout: () => { STATE._xhr = null; reject(new Error('超时')); },
        onabort: () => { STATE._xhr = null; reject(new Error('已中止')); },
      });
    });
  }
  // base/key 由调用方从「实时输入框」传入(不读已保存的 CFG)——这样自定义端点未保存也能拉取;成功即缓存供下拉预填
  function refreshModels(base, key, cb) {
    base = cleanBaseUrl(base);
    GM_xmlhttpRequest({ method: 'GET', url: base + '/models', headers: { Authorization: 'Bearer ' + (key || '') }, responseType: 'text', timeout: 20000,
      onload: (r) => { let ids = []; try { const d = JSON.parse(r.responseText); ids = (d.data || d.models || []).map((m) => (typeof m === 'string' ? m : m.id)).filter(Boolean); } catch (e) {} if (ids.length) GM_setValue(MODELS_CACHE_K, JSON.stringify(ids)); cb(ids, r.status); }, onerror: () => cb([], 0), ontimeout: () => cb([], -1) });
  }
  function bankLookup(stem) {
    if (!stem) return null;
    const norm = (s) => (s || '').replace(/\s+/g, '').replace(/[，。、？?.,;；:：]/g, '');
    const ns = norm(stem);
    for (const k in BANK) { const nk = norm(k); if (nk && (ns.includes(nk) || nk.includes(ns))) { const v = BANK[k]; return Array.isArray(v) ? v.map((x) => ('' + x).toUpperCase()) : (String(v).toUpperCase().match(/[A-Z]/g) || []); } }
    return null;
  }

  /* ---------- 测验 ---------- */
  const GAP_NOT_BTN = ':not([type="radio"]):not([type="checkbox"]):not([type="hidden"]):not([type="button"]):not([type="submit"])';
  function findGapInputs(root) {
    const sels = [
      'input[placeholder*="答案"]', 'input[placeholder*="请输入"]',
      'textarea[placeholder*="答案"]', 'textarea[placeholder*="请输入"]',
      '#fill-blanks-label', '.option-label-default', '.right-subjects-content',
      '.test-content', '.contentArea', '[class*="gap"]',
    ].flatMap((s) => (/^(input|textarea)/.test(s) ? [s] : [s + ' input' + GAP_NOT_BTN, s + ' textarea']));
    return qa(sels.join(', '), root).filter((el) => {
      if (!vis(el) || el.disabled || el.readOnly || (typeof el.hasAttribute === 'function' && el.hasAttribute('disabled'))) return false;
      if (typeof el.closest === 'function' && el.closest('#sxz-panel, #sxz-config, #sxz-fab')) return false;
      return !/search|kw|filter/i.test((el.name || '') + ' ' + (el.id || '') + ' ' + (el.className || ''));
    });
  }
  async function fillGapInput(input, val) {
    if (!input || val == null) return;
    const str = '' + val;
    const doc = input.ownerDocument || document;
    // 主文档优先用 W(unsafeWindow) 获取原型与事件构造器,避开 @grant 沙盒 Proxy 窗口差异
    const win = (doc && doc !== document && doc.defaultView) ? doc.defaultView : (W || (doc && doc.defaultView) || window);
    try {
      input.focus();
      try { input.dispatchEvent(new win.FocusEvent('focusin', { bubbles: true })); } catch (e) {}
      try { input.dispatchEvent(new win.Event('focus', { bubbles: false })); } catch (e) {}

      const proto = (input.tagName === 'TEXTAREA' ? win.HTMLTextAreaElement : win.HTMLInputElement)?.prototype;
      const setter = proto && Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      const prevVal = input.value;

      let sawNativeInput = false;
      const onNativeInput = () => { sawNativeInput = true; };
      input.addEventListener('input', onNativeInput, true);

      let usedExec = false;
      try {
        if (prevVal && typeof input.setSelectionRange === 'function') {
          try { input.setSelectionRange(0, prevVal.length); } catch (e) {}
        }
        if (typeof input.select === 'function') input.select();
        if (typeof doc.execCommand === 'function' && doc.execCommand('insertText', false, str) && input.value === str) {
          usedExec = true;
        }
      } catch (e) {} finally {
        input.removeEventListener('input', onNativeInput, true);
      }

      if (!usedExec) {
        if (setter) setter.call(input, str);
        else input.value = str;
      }

      if (input._valueTracker && typeof input._valueTracker.setValue === 'function') {
        input._valueTracker.setValue(prevVal === str ? '' : prevVal);
      }

      // 仅在 execCommand 未触发原生 input 或需唤醒受控 _valueTracker 时补发干净 input;绝不派发 compositionstart/Enter
      if (!usedExec || !sawNativeInput || input._valueTracker) {
        if (!usedExec) {
          try { input.dispatchEvent(new win.InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'insertText', data: str })); } catch (e) {}
        }
        try {
          input.dispatchEvent(new win.InputEvent('input', { bubbles: true, cancelable: true, inputType: 'insertText', data: str }));
        } catch (e) {
          input.dispatchEvent(new win.Event('input', { bubbles: true, cancelable: true }));
        }
      }

      await sleep(150);
      input.dispatchEvent(new win.Event('change', { bubbles: true, cancelable: true }));
      await sleep(80);
      // 优先让原生 input.blur() 触发真实 FocusEvent('blur'/'focusout');仅在未成功触发原生失焦(如标签页后台)时手动兜底补发
      let sawBlur = false;
      const onNativeBlur = () => { sawBlur = true; };
      input.addEventListener('blur', onNativeBlur, true);
      try {
        if (typeof input.blur === 'function') input.blur();
      } finally {
        input.removeEventListener('blur', onNativeBlur, true);
      }
      if (!sawBlur) {
        try { input.dispatchEvent(new win.FocusEvent('focusout', { bubbles: true })); } catch (e) {}
        try { input.dispatchEvent(new win.FocusEvent('blur', { bubbles: false })); } catch (e) { input.dispatchEvent(new win.Event('blur', { bubbles: false })); }
      }
    } catch (e) {
      input.value = str;
    }
  }
  // 剥离模型输出正文中携带的 <think>...</think> 思维链（含被截断的未闭合标签），避免污染选项与填空解析
  function stripThinkBlocks(text) {
    return ('' + (text || ''))
      .replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, '')
      .replace(/<think\b[^>]*>[\s\S]*/gi, '')
      .trim();
  }
  function parseGapAnswers(content, count = 1) {
    const cleaned = stripThinkBlocks(content);
    if (!cleaned) return [];
    const tagMatches = [...cleaned.matchAll(/(?:最终)?答案\s*[：:]\s*([^\r\n]+)/g)];
    const source = tagMatches.length ? tagMatches[tagMatches.length - 1][1].trim() : cleaned;
    let lines = source
      .split(/[\r\n]+|[;；]+/)
      .map((s) => s.replace(/^(空?\d+[\.、:：\s]+|第\d+空[\.、:：\s]+)/, '').trim())
      .filter(Boolean);
    if (lines.length === 0 && source.trim()) {
      lines = [source.trim().replace(/^(空?\d+[\.、:：\s]+|第\d+空[\.、:：\s]+)/, '').trim()];
    }
    return lines.slice(0, count || 1);
  }
  // 随堂测验与结课考试共用的稳态读题(防撕裂读:index、题干与选项/输入框数连续两读一致才认)
  async function readStableWith(shouldContinue) {
    for (let i = 0; i < 7 && shouldContinue(); i++) {
      const a = readQuestion(); await sleep(200); const b = readQuestion();
      const aGap = /填空/.test(a.type), bGap = /填空/.test(b.type);
      if (a.index === b.index && b.index > 0 && a.stem === b.stem && (b.stem.length > 0 || i >= 2)) {
        if (bGap && aGap && b.gapInputs.length > 0 && a.gapInputs.length === b.gapInputs.length) return b;
        if (!bGap && !aGap && b.options.length > 0 && a.options.length === b.options.length) return b;
      }
    }
    return null;
  }
  // 随堂测验与结课考试共用的填空题逐空填写+失焦落地逻辑
  async function placeGapAnswers(myIdx, myTotal, want, prefix = '') {
    const inputs = findGapInputs();
    let filled = 0;
    for (let k = 0; k < inputs.length; k++) {
      if (readQuestion().index !== myIdx) break;
      const raw = want[k] != null ? want[k] : (want[0] || '');
      const val = (raw == null ? '' : '' + raw).trim();
      if (!val) continue;
      const beforeVal = inputs[k].value;
      await fillGapInput(inputs[k], val);
      await sleep(220);
      if ((inputs[k].value || '').trim().length > 0) filled++;
      log(`${prefix}填空第${myIdx}/${myTotal}题 空${k + 1}: "${beforeVal}" → "${inputs[k].value}" (目标="${val}")`);
    }
    blurActiveInput();
    return inputs.length > 0 && filled > 0;
  }
  const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  function getOptionEls(root) {
    const items = qa('.option-list-item', root).filter(vis);
    return items.length ? items : qa('[class*="option-item"], label.option-list, .kltCourse-radio-wrapper, .kltCourse-checkbox-wrapper', root).filter(vis);
  }
  // 随堂测验与结课考试共用的选项穿透点击（点 label → 项本体 → 原生 input 逐级兜底，最多 3 轮）
  async function clickOptByLetter(L, myIdx, shouldContinue = () => STATE.running) {
    for (let a = 0; a < 3; a++) {
      if (!shouldContinue() || readQuestion().index !== myIdx) return false;
      let o = freshOpt(L, myIdx); if (!o) return false;
      if (isSelStrict(o.el)) return true;
      clickReal(o.label); await sleep(300);
      o = freshOpt(L, myIdx); if (o && isSelStrict(o.el)) return true;
      if (o) {
        clickReal(o.el); await sleep(180);
        const inp = o.el.querySelector('input'); if (inp) { clickReal(inp); await sleep(180); }
        o = freshOpt(L, myIdx); if (o && isSelStrict(o.el)) return true;
      }
    }
    return false;
  }
  // 随堂测验与结课考试共用的选择/判断题落点（多选逐项勾选并取消非目标；单选支持重测时对已选项再激活）
  async function placeChoiceAnswer(qd, want, { shouldContinue = () => STATE.running, singleRetrigger = false, settleMs = 200 } = {}) {
    const myIdx = qd.index, multi = /多选/.test(qd.type);
    if (multi) {
      for (const L of want) {
        if (!shouldContinue() || readQuestion().index !== myIdx) break;
        await clickOptByLetter(L, myIdx, shouldContinue);
      }
      if (readQuestion().index === myIdx) {
        getOptionEls().forEach((it, idx) => {
          const L = letterOf(it, idx);
          if (L && isSelStrict(it) && want.indexOf(L) < 0) clickReal(q('label', it) || it);
        });
      }
      await sleep(settleMs);
      return true;
    }
    const tgt = (want && want[0]) || '';
    if (!tgt) return false;
    const fo = freshOpt(tgt, myIdx);
    if (singleRetrigger && fo && isSelStrict(fo.el)) {
      clickReal(fo.label); await sleep(380);
      const fo2 = freshOpt(tgt, myIdx);
      if (fo2 && !isSelStrict(fo2.el)) { clickReal(fo2.label); await sleep(300); }
    } else {
      await clickOptByLetter(tgt, myIdx, shouldContinue);
    }
    return true;
  }
  // 防平台 500ms trailing 节流误翻多题的切题与换题等待助手
  async function turnNextWithThrottle(lastTurnAt, clickFn, myIdx, shouldContinue, maxPolls = 6, pollMs = 360, allowExitAnswering = true) {
    const elapsed = Date.now() - lastTurnAt;
    if (lastTurnAt > 0 && elapsed < 600) await sleep(600 - elapsed);
    const turnedAt = Date.now();
    clickFn();
    for (let j = 0; j < maxPolls && shouldContinue(); j++) {
      await sleep(pollMs);
      if ((allowExitAnswering && !inAnswering()) || readQuestion().index !== myIdx) {
        return { advanced: true, turnedAt: Date.now() };
      }
    }
    return { advanced: false, turnedAt };
  }
  function normalizeWant(letters, isGap) {
    return isGap ? (letters && letters.length ? letters : ['']) : (letters && letters.length ? letters : []);
  }
  function hasTargetAnswer(want, isGap) {
    return isGap
      ? !!(want && want.some((w) => ('' + (w || '')).trim().length > 0))
      : !!(want && want.length > 0);
  }

  // 读取游离克隆节点文本时在块级/独立标签边界保留空格，防"已答11/11"+"1、"粘连吞掉题号数字
  function readCloneText(el) {
    if (!el) return '';
    try {
      const c = el.cloneNode(true);
      qa('div,p,li,tr,td,th,br,h1,h2,h3,h4,h5,h6,section,header,.type-name,.answered-count,.subtitle_index,.ks-title,.return-score', c).forEach((b) => {
        if (b.tagName === 'BR') { if (b.parentNode) b.parentNode.replaceChild(document.createTextNode(' '), b); return; }
        b.insertBefore(document.createTextNode(' '), b.firstChild);
        b.appendChild(document.createTextNode(' '));
      });
      return (c.textContent || c.innerText || '').replace(/\s+/g, ' ').trim();
    } catch (e) {
      return (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
    }
  }

  function readQuestion() {
    const typeEl = q('.type-name') || findByText(/^(单选题|多选题|判断题|填空题)$/);
    let type = typeEl ? (typeEl.innerText || '').trim() : '';
    const pageTxt = pageBodyText();
    const idxM = pageTxt.match(/第\s*(\d+)\s*\/\s*(\d+)\s*题/);
    const index = idxM ? +idxM[1] : 1, total = idxM ? +idxM[2] : 1;
    const ansM = pageTxt.match(/已答[:：]?\s*(\d+)\s*\/\s*(\d+)/);
    const answered = ansM ? +ansM[1] : 0;
    const options = getOptionEls().map((it, idx) => {
      const con = q('.option-content', it);
      const text = (con ? (con.innerText || con.textContent || '') : (it.innerText || it.textContent || '')).trim();
      return { letter: letterOf(it, idx), text: text.replace(/^[A-Z][\.、．\s]+/, '').trim(), el: it, label: q('label', it) || it };
    }).filter((o) => o.letter);
    const gapInputs = findGapInputs();
    if (!type) {
      if (options.length) type = options.length > 2 ? '单选题' : '判断题';
      else if (gapInputs.length) type = '填空题';
      else type = '单选题';
    } else if (gapInputs.length && !options.length) {
      type = '填空题';
    }
    // 题干容器:结课考试 live 页【无 .test-content】,若 fallback 到 body 会把"姓名/考号/剩余时间/答题卡(第1题…)"全吞进题干 → 查库永远 0 命中。
    // 优先取「.type-name 最近的含 .option-list-item 祖先块」(右侧题目区,只含 题型+题干+选项+本题导航),与入库时 harvest 同款,保证题干一致。
    let root = null;
    if (typeEl) { let box = typeEl.parentElement, hop = 0; while (box && box.querySelectorAll('.option-list-item, [class*="option-item"], label.option-list, input').length === 0 && hop < 10) { box = box.parentElement; hop++; } root = box; }
    root = root || q('.test-content') || q('.contentArea') || document.body;
    // 克隆并剔除选项、填空区、详情解析与导航节点，保证「答题页」与「答题详情页」提取出的题干完全一致（且不受选项文字/字母干扰）
    let full = '', strippedOpts = false;
    try {
      const boxClone = root.cloneNode(true);
      qa('.subject-parses-wrapper, .correct-answer, [class*="correct-answer"], .subject-btns, .submit-btn, .goto-score, .return-score, .subtitle_index', boxClone).forEach((n) => n.remove());
      if (qa('.main-title, .subject-title', boxClone).some((n) => (n.textContent || '').trim().length >= 4)) {
        qa('.ks-title, .quiz-head', boxClone).forEach((n) => n.remove());
      }
      const optRemoved = boxClone.cloneNode(true);
      qa('.option-list-item, [class*="option-item"], .kltCourse-radio-wrapper, .kltCourse-checkbox-wrapper, .gap-list, #fill-blanks-label', optRemoved).forEach((n) => n.remove());
      const cleanTxt = readCloneText(optRemoved);
      if (cleanTxt.length >= 4) { full = cleanTxt; strippedOpts = true; }
      else full = readCloneText(boxClone);
    } catch (e) {
      full = (root.innerText || '').replace(/\s+/g, ' ');
    }
    if (!strippedOpts) options.forEach((o) => { if (o.text) full = full.split(o.text).join(' '); });
    const stem = cleanQuestionStem(full); // 与结课 API/复盘采集共享同一题干清洗，防止同题生成不同 key
    return { type, index, total, answered, options, gapInputs, stem };
  }
  function quizSystemMsg() { return { role: 'system', content: '你是严谨的中文选择题与填空题答题助手。同一场测验里我会逐题发给你单选/多选/判断/填空题。\n- 选择/判断题:只回答正确选项的字母(如 B, ABD),不要解释和标点;\n- 填空题:直接给出填空词本身,多个空每行一个,绝对不要解释、不要引言、不要带标点废话。' }; }
  function questionMsg(qd) {
    if (/填空/.test(qd.type)) {
      const count = (qd.gapInputs && qd.gapInputs.length) || 1;
      return { role: 'user', content: `第${qd.index}/${qd.total}题(填空题,共${count}个空):${qd.stem}\n请直接给出这${count}个空的填空内容。若有多个空每行一个；若只有1个空直接回答答案词本身。不要解释、不要引言、不要标点。` };
    }
    const lines = qd.options.map((o) => `${o.letter}. ${o.text}`).join('\n');
    return { role: 'user', content: `第${qd.index}/${qd.total}题(${qd.type}):${qd.stem}\n${lines}\n只回答字母:` };
  }
  function trimConvo() { const c = STATE.convo; if (c && c.length > 41) STATE.convo = [c[0]].concat(c.slice(c.length - 40)); } // 控 token:保 system + 最近 40 条
  function parseLetters(content, qd) {
    const cleaned = stripThinkBlocks(content);
    if (!cleaned) return [];
    const valid = qd.options.map((o) => o.letter);
    const tagMatches = [...cleaned.matchAll(/(?:最终)?答案\s*[：:]\s*([A-Za-z\s,、]+)/g)];
    const letterSrc = tagMatches.length ? tagMatches[tagMatches.length - 1][1] : cleaned;
    let got = (letterSrc.toUpperCase().match(/[A-Z]/g) || []).filter((l) => valid.includes(l));
    if (!got.length) {
      for (const o of qd.options) { if (o.text && cleaned.includes(o.text)) got.push(o.letter); }
      if (/正确|对|是|√|true/i.test(cleaned) && !got.length) { const t = qd.options.find((o) => /正确|对/.test(o.text)); if (t) got.push(t.letter); }
      if (/错误|错|否|×|false/i.test(cleaned) && !got.length) { const f = qd.options.find((o) => /错误|错/.test(o.text)); if (f) got.push(f.letter); }
    }
    if (!/多选/.test(qd.type)) got = got.slice(0, 1);
    return [...new Set(got)];
  }
  // label!=null 时由本函数按阶段更新状态栏:查题库=「搜索中…」、调 AI=「思考中…」/「重试中(1/1)…」
  async function getAnswer(qd, label) {
    const sk = normStem(qd.stem);
    const isGap = /填空/.test(qd.type);
    const gapCnt = (qd.gapInputs && qd.gapInputs.length) || 1;
    const note = (s, k) => { if (label != null) setNote(label + s, k || 'busy'); };
    // ① 本场记忆与浏览器持久化已知正确内容库(支持多候选防同题干不同选项覆盖)
    const knownCands = knownGetCandidates(sk, qd.type);
    if (knownCands.length) {
      if (isGap) {
        const hit = knownCands.find((c) => c.texts.length === gapCnt) || knownCands[0];
        if (hit && hit.texts.length) return { letters: hit.texts, src: '已知正确', isGap: true };
      } else {
        for (const c of knownCands) {
          const ls = matchChoiceTexts(qd, c.texts);
          if (ls.length) return { letters: ls, src: '已知正确', isGap: false };
        }
        const validSet = new Set((qd.options || []).map((o) => o.letter));
        for (const c of knownCands) {
          const lf = c.texts.map((t) => ('' + t).trim().toUpperCase()).filter((L) => validSet.has(L));
          if (lf.length) return { letters: lf, src: '已知正确', isGap: false };
        }
      }
    }
    // ② 本地手工字母库 + ③ 私有云题库优先查库
    if (CFG.answerSource !== 'ai') {
      const bank = bankLookup(qd.stem);
      if (bank && bank.length) return { letters: bank, src: '本地题库', isGap };
      if (bankBase()) {
        note('题库搜索中…');
        const remoteCands = await bankRemoteSearchAll(qd.stem, qd.type);
        if (remoteCands && remoteCands.length) {
          if (isGap) {
            const hit = remoteCands.find((c) => c.texts.length === gapCnt) || remoteCands[0];
            if (hit && hit.texts.length) {
              knownSet(qd.stem, qd.type, hit.texts);
              markSyncedItems(bankBase(), [{ stem: qd.stem, qtype: qd.type, texts: hit.texts }]);
              return { letters: hit.texts, src: '云题库', isGap: true };
            }
          } else {
            for (const c of remoteCands) {
              const ls = matchChoiceTexts(qd, c.texts);
              if (ls.length) {
                knownSet(qd.stem, qd.type, c.texts);
                markSyncedItems(bankBase(), [{ stem: qd.stem, qtype: qd.type, texts: c.texts }]);
                return { letters: ls, src: '云题库', isGap: false };
              }
            }
          }
        }
      }
      if (CFG.answerSource === 'bank') return { letters: [], src: '题库未命中', isGap };
    }
    note('AI 思考中…');
    // ④ AI(同一对话,做题内最多重试 1 次且显式提示正在重试；截断时自动提档 max_tokens 至 4096)
    if (!STATE.convo || !STATE.convo.length) STATE.convo = [quizSystemMsg()];
    STATE.convo.push(questionMsg(qd));
    let ai = [], err = '', lastTruncated = false, hasCustomMax = false;
    for (let attempt = 0; attempt < 2 && !STATE.quizAbort; attempt++) {
      const callOpts = (attempt > 0 && lastTruncated && !hasCustomMax) ? { maxTokens: 4096 } : {};
      try {
        const c = await callLLM(STATE.convo, callOpts);
        if (isGap) ai = parseGapAnswers(c, (qd.gapInputs && qd.gapInputs.length) || 1);
        else ai = parseLetters(c, qd);
        if (ai.length) {
          STATE.convo.push({ role: 'assistant', content: isGap ? ai.join(';') : ai.join('') });
          err = '';
          break;
        }
        err = isGap ? '未提取到有效填空内容' : '未提取到有效选项';
      } catch (e) {
        err = (e && e.message) ? e.message : '未知错误';
        lastTruncated = !!(e && e.isLengthTruncated);
        hasCustomMax = !!(e && e.hasCustomMax);
      }
      if (attempt === 0 && !STATE.quizAbort) {
        const brief = (err || '请求失败').slice(0, 32);
        note(`AI 重试中(1/1: ${brief})…`);
        log(`${label || ''}AI 第1次失败(${err})，900ms 后重试 1 次…`);
        await sleep(900);
        if (STATE.quizAbort) break;
        note(`AI 重试中(1/1: ${brief})…`);
      }
    }
    if (!ai.length) STATE.convo.push({ role: 'assistant', content: '(未作答)' });
    trimConvo();
    return { letters: ai, src: ai.length ? 'AI' : ('AI失败:' + (err || '未知错误')), isGap };
  }
  // 优先直接定位 .subject-btn 内的"下一题",防止第1题仅有1个子按钮时 findByText 误中外层 .subject-btns 容器
  function clickNextQ() {
    const byCls = qa('.subject-btn').filter(vis).find((e) => /^下一题$/.test((e.innerText || e.textContent || '').trim()));
    return clickReal(byCls || findByText(/^下一题$/));
  }
  function isBtnDisabled(el) {
    if (!el) return true;
    try {
      if (el.disabled === true || (typeof el.hasAttribute === 'function' && el.hasAttribute('disabled'))) return true;
      if (el.getAttribute && el.getAttribute('aria-disabled') === 'true') return true;
      if (/(^|[\s_-])disabled([\s_-]|$)/i.test('' + (el.className || ''))) return true;
    } catch (e) {}
    return false;
  }
  // 实测平台底部与右上角可能并存多个「交卷」按钮(底部可能带 disabled),优先点击可见且未禁用的按钮
  function clickSubmit() {
    const cands = [
      ...qa('.submit-btn').filter(vis),
      ...qa('button,[class*="btn"],p,div,span,a').filter((e) => vis(e) && e.children.length <= 2 && /^交卷$/.test((e.innerText || e.textContent || '').replace(/\s+/g, ''))),
    ];
    const target = cands.find((el) => !isBtnDisabled(el)) || cands[0] || q('.submit-btn') || findByText(/^交卷$/);
    return clickReal(target);
  }
  // 测验开始/重测按钮:.start-test(排除"详情")或文字(开始测验/开始作答/开始加载/再测一次/进入…)
  function startQuizBtn() {
    let el = qa('.start-test').filter((e) => vis(e) && !/详情/.test((e.innerText || e.textContent || ''))).find((e) => /开始|加载|再测|作答|答题|进入/.test((e.innerText || e.textContent || '')));
    if (!el) el = findByText(/^(开始测验|开始答题|开始作答|开始加载|开始|再测一次|进入测验|进入答题)$/);
    return el || null;
  }
  // 归约弹窗操作节点：避免树序先命中外层包装 div 而漏掉内层 <button>，同时把内层 <span> 归约到外层 <button>
  function resolveDialogActionBtn(el) {
    if (!el || !vis(el)) return null;
    const isNativeBtn = /^(BUTTON|A)$/.test(el.tagName) || (typeof el.getAttribute === 'function' && el.getAttribute('role') === 'button');
    if (!isNativeBtn && typeof el.querySelector === 'function') {
      const inner = el.querySelector('button,a,[role="button"]');
      if (inner && vis(inner)) return inner;
    }
    const host = typeof el.closest === 'function' ? el.closest('button,a,[role="button"]') : null;
    return (host && vis(host)) ? host : el;
  }
  // 交卷确认框:按钮文字是"确 认"(带空格),需归一化匹配;优先点 modal 主按钮,并归约到按钮载体
  function clickConfirmBtn() {
    const btn = q('.kltCourse-modal-root .kltCourse-btn-primary') || q('[class*=modal] [class*=btn-primary]');
    if (btn && vis(btn)) { clickReal(btn); return true; }
    const el = qa('button,[class*="btn"],span,div,p').find((e) => { if (!vis(e) || e.children.length > 2) return false; const t = (e.innerText || e.textContent || '').replace(/\s+/g, ''); return /^(确认|确定|确认提交|提交|是|好的)$/.test(t); });
    const target = resolveDialogActionBtn(el);
    if (target) { clickReal(target); return true; }
    return false;
  }
  /**
   * 统一交卷与弹窗确认等待流：提交全程锁定并发自动确认，点击确认后进入冷却窗口等待后端响应，
   * 避免平台先清 localStorage 后异步交卷时重按触发仅携带末题的并发覆盖请求。
   */
  async function submitWithConfirmLoop({ triggerSubmit, findAndClickConfirm, isDone, shouldContinue, onConfirmClick, confirmCooldownMs = 4000, retrySubmitMs = 1200, maxWaitMs = 12000 }) {
    if (STATE._submitting || !shouldContinue()) return { ok: false, confirmedClicks: 0 };
    STATE._submitting = true;
    let confirmedClicks = 0;
    try {
      const startAt = Date.now();
      let lastSubmitAt = startAt;
      let lastConfirmAt = 0;
      triggerSubmit();
      for (let k = 0; k < 3 && shouldContinue(); k++) {
        await sleep(300);
        if (isDone()) return { ok: true, confirmedClicks };
      }
      while (shouldContinue() && Date.now() - startAt < maxWaitMs) {
        if (isDone()) return { ok: true, confirmedClicks };
        const now = Date.now();
        if (lastConfirmAt > 0 && now - lastConfirmAt < confirmCooldownMs) {
          await sleep(350);
          continue;
        }
        if (findAndClickConfirm()) {
          lastConfirmAt = Date.now();
          confirmedClicks++;
          if (typeof onConfirmClick === 'function') onConfirmClick(confirmedClicks);
        } else if (now - lastSubmitAt >= retrySubmitMs) {
          lastSubmitAt = now;
          triggerSubmit();
        }
        await sleep(350);
      }
      return { ok: isDone(), confirmedClicks };
    } finally {
      STATE._submitting = false;
    }
  }

  function inAnswering() {
    return !!(
      (q('.type-name') || findByText(/^(单选题|多选题|判断题|填空题)$/)) &&
      (q('.option-list-item') || q('[class*="option-item"]') || q('.kltCourse-radio-wrapper') || q('.kltCourse-checkbox-wrapper') || q('input[type=radio],input[type=checkbox]') || findGapInputs().length > 0)
    );
  }
  // 读"最新答题详情":逐题走查(.subject-btn 下一题翻题),提取每题作答、对错与页面明文"正确答案",读完点"返回"回落地页
  async function readQuizDetail() {
    const startNode = currentNodeText();
    const detailBtn = findByText(/^最新答题详情$/) || qa('.start-test').filter((e) => /详情/.test(e.innerText || ''))[0];
    if (!detailBtn) return [];
    clickReal(detailBtn);
    let ok = false;
    for (let k = 0; k < 14 && currentNodeText() === startNode && !STATE.quizAbort; k++) {
      await sleep(500);
      if (/第\s*\d+\s*\/\s*[1-9]\d*\s*题/.test(pageBodyText())) { ok = true; break; }
    }
    if (!ok) return [];
    await sleep(300);
    const out = []; let guard = 0, last = -1;
    while (guard++ < 40 && currentNodeText() === startNode && !STATE.quizAbort) {
      const m = pageBodyText().match(/第\s*(\d+)\s*\/\s*(\d+)\s*题/);
      if (!m) break;
      const c = +m[1], t = +m[2];
      const rq = readQuestion();
      const isGapQ = /填空/.test(rq.type) || (rq.gapInputs && rq.gapInputs.length > 0 && (!rq.options || !rq.options.length));
      const pw = q('.subject-parses-wrapper');
      const rawParse = pw ? (pw.innerText || pw.textContent || '') : '';
      const headParse = (rawParse.split(/答案解析[：:]/)[0] || rawParse).trim();
      // 剥除 "正确答案：..." 再判对错，避免判断题标准答案"错误"二字被误判成答错
      const statusTxt = headParse.replace(/正确答案[：:][^\r\n]*/g, '').replace(/\s+/g, '');
      const hasFalseBlank = !!q('.fill-blanks-input-false, [aria-label="close"]');
      const right = !hasFalseBlank && /答对|全部正确|恭喜/.test(statusTxt) && !/答错|遗憾/.test(statusTxt);

      let mine = '', mineTexts = [], correctTexts = [];
      if (isGapQ) {
        const vals = (rq.gapInputs || []).map((inp) => (inp.value || '').trim());
        mine = vals.filter(Boolean).join(' ; ');
        mineTexts = vals.filter(Boolean);
        const caEls = qa('.correct-answer, [class*="correct-answer"]').filter(vis);
        correctTexts = caEls
          .map((el) => (el.innerText || el.textContent || '').trim().replace(/^正确答案[：:]\s*/, '').trim())
          .filter(Boolean);
        if (!correctTexts.length) {
          const gapWrap = q('#fill-blanks-label, .gap-list') || (q('.type-name') && q('.type-name').parentElement && q('.type-name').parentElement.parentElement) || document.body;
          const gwClone = gapWrap.cloneNode(true);
          qa('.subject-parses-wrapper', gwClone).forEach((n) => n.remove());
          const lines = ((gwClone.innerText || gwClone.textContent || '').match(/正确答案[：:]\s*([^\r\n]+)/g) || []);
          correctTexts = lines.map((ln) => ln.replace(/^正确答案[：:]\s*/, '').trim()).filter(Boolean);
        }
      } else {
        const selOpts = (rq.options || []).filter((o) => isSelStrict(o.el));
        mine = selOpts.map((o) => o.letter).join('');
        mineTexts = selOpts.map((o) => o.text).filter(Boolean);
        const cm = headParse.match(/正确答案[：:]\s*([^\r\n]+)/);
        const ansRaw = cm ? cm[1].replace(/(?:我的得分|答案解析|恭喜|太遗憾)[\s\S]*/, '').trim() : '';
        if (ansRaw) {
          if (/^(正确|对|√)$/i.test(ansRaw)) {
            const hit = (rq.options || []).find((o) => /^(正确|对)$/.test((o.text || '').trim()));
            correctTexts = [hit ? hit.text : '正确'];
          } else if (/^(错误|错|×)$/i.test(ansRaw)) {
            const hit = (rq.options || []).find((o) => /^(错误|错)$/.test((o.text || '').trim()));
            correctTexts = [hit ? hit.text : '错误'];
          } else {
            const validSet = new Set((rq.options || []).map((o) => o.letter));
            const letters = /^[A-Za-z\s,，、.;；]+$/.test(ansRaw) ? (ansRaw.toUpperCase().match(/[A-Z]/g) || []).filter((L) => validSet.has(L)) : [];
            if (letters.length) {
              correctTexts = letters
                .map((L) => { const opt = (rq.options || []).find((o) => o.letter === L); return opt ? (opt.text || L) : L; })
                .filter(Boolean);
            } else {
              correctTexts = [ansRaw];
            }
          }
        }
      }

      out.push({ idx: c, total: t, mine, mineTexts, correctTexts, right, stem: rq.stem || '', type: rq.type || '' });
      if (c >= t || c === last) break;
      last = c;
      const nb = qa('.subject-btn').filter(vis).filter((e) => /下一题/.test(e.innerText || '')).pop();
      if (!nb) break;
      clickReal(nb);
      for (let w = 0; w < 8 && currentNodeText() === startNode && !STATE.quizAbort; w++) {
        await sleep(280);
        const nm = pageBodyText().match(/第\s*(\d+)\s*\/\s*(\d+)\s*题/);
        if (nm && +nm[1] !== c) break;
      }
      await sleep(160);
    }
    const back = q('.goto-score') || findByText(/^<?\s*返回$/);
    if (back) {
      clickReal(back);
      for (let w = 0; w < 12 && currentNodeText() === startNode && !STATE.quizAbort; w++) {
        await sleep(300);
        if (startQuizBtn()) break;
      }
    }
    return out;
  }
  function normStem(s) { return ('' + (s || '')).toLowerCase().replace(/[\s　、，。；：！？,.;:!?（）()【】\[\]《》<>{}"'`~·…—_\/\\|=+*&^%$#@\-]+/g, '').slice(0, 200); } // 去空白+标点+小写:内容/题干匹配更稳
  function letterOf(it, idxHint) {
    try {
      const ord = q('.option-order-str', it) || q('.option-order', it);
      const con = q('.option-content', it);
      let L = ord ? (ord.innerText || ord.textContent || '').trim().replace(/[^A-Za-z]/g, '').toUpperCase() : '';
      const rawTxt = (it.innerText || it.textContent || '').trim();
      if (!L) { const mm = rawTxt.match(/^([A-Z])\b/); L = mm ? mm[1] : ''; }
      if (!L) {
        const txt = (con ? (con.innerText || con.textContent || '') : rawTxt).trim();
        if (/^正确$|^对$/.test(txt)) return 'A';
        if (/^错误$|^错$/.test(txt)) return 'B';
        const idx = idxHint != null ? idxHint : (it.parentElement ? getOptionEls(it.parentElement).indexOf(it) : -1);
        if (idx >= 0 && idx < 26) return LETTERS[idx];
      }
      return L;
    } catch (e) { return ''; }
  }
  // 收紧选中判定:兼容原生 checked、aria-checked 及 Vue class 选中态(严格排除 unchecked/inactive 等反义词)
  function isSelStrict(it) {
    try {
      if (!it) return false;
      const inp = it.querySelector('input[type=radio],input[type=checkbox],input.kltCourse-radio-input');
      if (inp && inp.checked) return true;
      if (it.getAttribute && it.getAttribute('aria-checked') === 'true') return true;
      if (it.querySelector('[aria-checked="true"]')) return true;
      const clsSelected = (el) => {
        if (!el || typeof el.className !== 'string' || !el.className) return false;
        return el.className.trim().split(/\s+/).some((c) => /(^|[-_])(checked|active|selected)$/i.test(c) && !/^(un|not[-_]|non[-_]|in|de)/i.test(c));
      };
      const nodes = [it, ...it.querySelectorAll('label, span[class*="radio"], span[class*="checkbox"], [class*="option"]')];
      return nodes.some(clsSelected);
    } catch (e) { return false; }
  }
  // 实时从当前 DOM 按字母取选项(不复用 await 前缓存的 el);题已变则返回 null,防落错题
  function freshOpt(letter, myIdx) {
    if (myIdx != null && readQuestion().index !== myIdx) return null;
    const it = getOptionEls().find((x, idx) => letterOf(x, idx) === letter);
    return it ? { el: it, label: q('label', it) || it } : null;
  }
  // 交卷结果:总分(满分)取"及格分/总分"的总分;我的得分取最高分;满分 = best>=total
  function quizResult() { const body = pageBodyText(); let total = null, best = null; const se = q('.score.img-box') || q('.score'); const tm = ((se && se.innerText) || '').match(/(\d+)\s*\/\s*(\d+)/); if (tm) total = +tm[2]; const be = q('.greenScore') || q('.redScore') || q('.myScore .get-score') || q('.right .get-score') || q('.get-score-box') || q('.myScore.img-box'); if (be) { const bm = (be.innerText || '').match(/(\d+)/); if (bm) best = +bm[1]; } if (total == null) { const m = body.match(/总分[^0-9]{0,4}(\d+)/); if (m) total = +m[1]; } const pass = /通过|及格|合格/.test(body) && !/不通过|不合格|未通过/.test(body); return { best, total, pass, perfect: total != null && best != null && best >= total }; }
  function cacheDetailAnswers(detail) {
    let cached = 0;
    const remoteItems = [];
    STATE.correctByStem = STATE.correctByStem || {};
    (detail || []).forEach((d) => {
      const k = normStem(d.stem || '');
      if (!k) return;
      const texts = (d.correctTexts && d.correctTexts.length)
        ? d.correctTexts
        : ((d.right && d.mineTexts && d.mineTexts.length) ? d.mineTexts : null);
      if (texts && texts.length) {
        knownSet(d.stem || '', d.type || '', texts);
        if (d.stem) remoteItems.push({ stem: d.stem, qtype: d.type || '', texts });
        cached++;
      }
    });
    if (remoteItems.length) bankRemoteAddBatch(remoteItems);
    return cached;
  }
  async function solveQuiz() {
    STATE.quizAbort = false;
    const startNode = currentNodeText();
    if (/结课测试/.test(startNode) && !CFG.autoFinalTest) { setNote('结课测试默认不自动 → 跳过', 'busy'); return; }
    // 已满分的测验直接跳过(避免重复刷已满分测验)
    if (findByText(/^再测一次$/)) { const pre = quizResult(); if (pre.perfect) { setNote('本测验已满分 ' + pre.best + '/' + pre.total + ' ✓ 跳过', 'ok'); return; } }
    // 对话与答案缓存管理:同一场测验保留,换小节才重置(须在落地页预读详情前执行,避免清空预读结果)
    if (STATE.convoNode !== startNode || !Array.isArray(STATE.convo) || !STATE.convo.length) { STATE.convo = [quizSystemMsg()]; STATE.convoNode = startNode; STATE.retries = 0; STATE.correctByStem = {}; }
    // 若停在未满分的"再测一次"落地页且页内已有"最新答题详情",先只读收取标准答案再重测
    if (!inAnswering() && findByText(/^再测一次$/) && !quizResult().perfect && !Object.keys(STATE.correctByStem || {}).length && CFG.quizRetryMax > 0) {
      const hasDetail = findByText(/^最新答题详情$/) || qa('.start-test').find((e) => /详情/.test(e.innerText || ''));
      if (hasDetail) {
        setNote('先读取最新答题详情标准答案…', 'busy');
        try {
          const preDetail = await readQuizDetail();
          const preCached = cacheDetailAnswers(preDetail);
          if (preDetail.length) log(`开测前详情已提取 ${preDetail.length} 题，缓存标准答案 ${preCached} 题`);
        } catch (e) {}
        if (STATE.quizAbort || currentNodeText() !== startNode) return;
      }
    }
    // 等并点击"开始测验/开始作答/开始加载/再测一次"等按钮(可能多步:开始测验→确定),直到进入答题
    let w = 0, clicks = 0;
    while (!STATE.quizAbort && currentNodeText() === startNode && w < 16000 && !inAnswering()) {
      const sb = startQuizBtn();
      if (sb && clicks < 6) { setNote('点击开始测验…', 'busy'); clickReal(sb); clicks++; await sleep(1800); w += 1800; }
      else { autoConfirm(); clickConfirmBtn(); setNote('测验加载中…', 'busy'); await sleep(700); w += 700; } // 处理"确定"确认弹窗 + 等加载
    }
    if (STATE.quizAbort || currentNodeText() !== startNode) return;
    if (!inAnswering()) { setNote('测验未进入答题(请手动点"开始测验")', 'err'); return; }
    const answersByIdx = {}, answersMeta = {};
    const total0 = readQuestion().total || 0;
    let lastTurnAt = 0;
    // 稳态读题(复用通用 readStableWith，防止切题瞬间撕裂读)
    const readStable = () => readStableWith(() => !STATE.quizAbort && currentNodeText() === startNode);
    // 直接交卷并确认弹窗(不再依赖平台存在 bug 的「已答 X/Y」计数回退);若防交白卷中止则返回 false
    async function submitQuiz() {
      if (STATE.quizAbort || currentNodeText() !== startNode) return false;
      if (!Object.keys(answersByIdx).length && total0 > 0) {
        setNote('⚠️ 本轮未作答任何题目，中止交卷(防交白卷)', 'err');
        return false;
      }
      // 预留 350ms 给框架同步最后一题的防抖与失焦写入，确保提交前数据模型已落地
      blurActiveInput();
      await sleep(350);
      setNote('交卷,确认提交…', 'busy');
      await submitWithConfirmLoop({
        triggerSubmit: clickSubmit,
        findAndClickConfirm: clickConfirmBtn,
        isDone: () => {
          const b = pageBodyText();
          return /我的得分|再测一次/.test(b) && !/确认要提交/.test(b);
        },
        shouldContinue: () => !STATE.quizAbort && currentNodeText() === startNode,
      });
      return true;
    }

    let guard = 0, lastIdx = -1, same = 0;
    while (!STATE.quizAbort && guard++ < 80) {
      if (currentNodeText() !== startNode) { setNote('节点已切换 → 停止答题'); return; } // 用户/脚本跳节 → 退出
      if (!inAnswering()) {
        let backIn = false;
        for (let w = 0; w < 6 && !STATE.quizAbort && currentNodeText() === startNode; w++) {
          await sleep(600);
          if (inAnswering() || q('.type-name')) { backIn = true; break; }
        }
        if (!backIn) { if (!q('.type-name') && !findByText(/^再测一次$/)) break; continue; }
      }
      const qd = await readStable();                 // 稳态读题(防撕裂)
      const isGap = qd && /填空/.test(qd.type);
      if (isGap) {
        if (!qd || !qd.gapInputs || !qd.gapInputs.length) { setNote('等待填空输入框加载…', 'busy'); await sleep(500); continue; }
      } else {
        if (!qd || !qd.options || !qd.options.length) { setNote('等待题目/选项加载…', 'busy'); await sleep(500); continue; }
      }
      const myIdx = qd.index, myTotal = qd.total;
      const qLabel = `第${myIdx}/${myTotal}题 · ${qd.type} · `;
      setNote(qLabel + (bankBase() ? '题库搜索中…' : 'AI 思考中…'), 'busy'); // 进入该题立即更新状态(有云库=搜索中 / 无云库=AI思考中)
      const { letters, src } = await getAnswer(qd, qLabel);  // label → 状态栏按阶段切「搜索中/思考中」
      if (STATE.quizAbort || currentNodeText() !== startNode) break;
      if (readQuestion().index !== myIdx) { continue; } // ★ await 后题已变 → 丢弃本次落点,重读(堵主竞态)
      const want = normalizeWant(letters, isGap);
      const hasAns = hasTargetAnswer(want, isGap);
      setNote(`第${myIdx}/${myTotal}题 · ${qd.type} → ${hasAns ? want.join(' / ') : '留空'} (${src})`, 'busy');
      if (hasAns) {
        if (isGap) await placeGapAnswers(myIdx, myTotal, want, '');
        else await placeChoiceAnswer(qd, want, { shouldContinue: () => !STATE.quizAbort, singleRetrigger: true, settleMs: 250 });
        answersByIdx[myIdx] = want;
        answersMeta[normStem(qd.stem)] = { stem: qd.stem, type: qd.type, want, texts: isGap ? want : want.map((L) => { const o = qd.options.find((x) => x.letter === L); return o ? o.text : ''; }).filter(Boolean) }; // 自记账(含正确选项内容),供满分总结
      }
      {
        const qs = readQuestion();
        log(`第${myIdx}/${myTotal}题(${qd.type})落点=${hasAns ? want.join('/') : '留空'} 平台已答=${qs.answered != null ? qs.answered + '/' + (qs.total || myTotal) : '未知'}`);
      }
      // 推进
      let advanced = false;
      if (isGap) {
        // 实测点击 div.subject-btn 不会自动移出输入框焦点;切题前再确保所有输入焦点已彻底释放并缓冲
        blurActiveInput();
        await sleep(420);
      } else if (hasAns) {
        for (let i = 0; i < 6 && !STATE.quizAbort; i++) {
          await sleep(360);
          if (!inAnswering()) { advanced = true; break; }
          if (readQuestion().index !== myIdx) { advanced = true; lastTurnAt = Date.now(); break; }
        }
      }
      if (STATE.quizAbort) break;
      if (!advanced) {
        if (myIdx >= myTotal) { log(`末题(${myIdx}/${myTotal})已处理 → 准备交卷`); break; }                 // 最后一题 → 出循环,直接交卷
        const r = await turnNextWithThrottle(lastTurnAt, clickNextQ, myIdx, () => !STATE.quizAbort, isGap ? 8 : 6, 360, true);
        advanced = r.advanced; lastTurnAt = r.turnedAt;
        if (!advanced) log(`⚠ ${isGap ? '填空' : '选择'}第${myIdx}题点击下一题后题号仍为${readQuestion().index}`);
      }
      const ni = inAnswering() ? readQuestion().index : -1;
      if (ni !== -1 && ni === lastIdx) { if (++same >= 3) { setNote('题号卡在第' + ni + '题,停止(避免乱跳)', 'err'); break; } } else { same = 0; lastIdx = ni; }
    }
    if (STATE.quizAbort) { setNote('已暂停(答题已中止)'); return; }

    if (!(await submitQuiz())) return; // 防交白卷/中止 → 不覆盖状态栏且不误触发重测
    await sleep(1200);

    // 满分重测:未满分(我的得分最高分 < 总分)就重测,直到满分或用尽重试次数
    const res = quizResult();
    setNote('交卷完成 ' + (res.best != null ? '得分' + res.best + (res.total != null ? '/' + res.total : '') : '') + (res.perfect ? ' 满分✓' : (res.pass ? ' 通过(未满分)' : ' 未过')), res.perfect ? 'ok' : (res.pass ? 'busy' : 'err'));
    if (res.perfect) {
      try {
        const items = [];
        Object.keys(answersMeta).forEach((k) => {
          const m = answersMeta[k];
          if (m && m.texts && m.texts.length) {
            knownSet(m.stem || '', m.type || '', m.texts);
            if (m.stem) items.push({ stem: m.stem, qtype: m.type || '', texts: m.texts });
          }
        });
        if (items.length) bankRemoteAddBatch(items);
        log('满分 → 已保存本地题库' + (bankBase() ? '并同步私有云题库' : ''));
      } catch (e) {}
    } // 只存满分确认的
    if (!res.perfect && !STATE.quizAbort && STATE.retries < CFG.quizRetryMax && currentNodeText() === startNode) {
      STATE.retries++;
      setNote('未满分,读取答题详情提取标准答案…', 'busy');
      let fb = `上一轮${res.best != null ? '得分' + res.best + (res.total != null ? '/' + res.total : '') : ''}未满分。`, detailFb = '';
      try {
        const detail = await readQuizDetail(); // 逐题正误 + 页面明文"正确答案"
        const nCached = cacheDetailAnswers(detail);
        if (detail.length) {
          log(`答题详情已读取 ${detail.length} 题，缓存标准答案 ${nCached} 题`);
          detailFb = '逐题判定:' + detail.map((d) => {
            const ansHint = (d.correctTexts && d.correctTexts.length) ? `，标准答案=${d.correctTexts.join(' / ')}` : '';
            return `第${d.idx}题你作答「${d.mine || '?'}」${d.right ? '✓正确' : '✗错误'}${ansHint}`;
          }).join(';') + '。重做要求:✓正确的题保持原答案不变;其余题严格对照标准答案修正,争取全部满分。';
        }
      } catch (e) {}
      fb += detailFb || '请结合你之前的作答重新审视,纠正可能答错的题,争取满分。';
      if (STATE.convo && STATE.convo.length) STATE.convo.push({ role: 'user', content: fb });
      if (STATE.quizAbort || currentNodeText() !== startNode) return;
      setNote('未满分,带逐题正误重测 ' + STATE.retries + '/' + CFG.quizRetryMax, 'busy'); await sleep(1200);
      const sb = startQuizBtn(); if (sb) { clickReal(sb); await sleep(2500); return solveQuiz(); }
    }
    STATE.retries = 0;
  }

  /* ============================================================ *
   *  结课考试(examContent 独立标签):答题循环 + 交卷 + 计时安全
   * ============================================================ */
  // 是否在结课考试作答页(URL examContent + 有题型组件;水印/无目录树)。不依赖 currentNodeText。
  // 答题详情/复盘页也走 examContent 路由且有 .type-name;靠每题级"正确答案：X"/"我的得分：X 分"判定(注意:结果汇总页"答题详情/考试报告"是按钮文字、"您的得分"非"我的得分",不能用来判复盘)
  function isExamReviewPage() { try { return /正确答案[：:]\s*[A-Z]|我的得分[：:]/.test(pageBodyText()); } catch (e) { return false; } }
  function onExamPage() { return (/\/examContent(\?|$)/.test(PATH + location.search) || (/\/iexam\//.test(PATH) && !!q('.exam-watermark') && !!q('.type-name'))) && !isExamReviewPage(); }
  // 结课考试结果汇总页(/examResult):显示得分/通过 + 「再考一次」「答题详情」按钮。用户点「再考一次」即 arm 托管重考。
  function onExamResultPage() { return /\/examResult(\?|$)/.test(PATH + location.search); }
  // 在 examInfo 入口页(显示规则+"开始考试")
  function onExamInfoPage() { return /\/examInfo(\?|$)/.test(PATH + location.search) || (/\/iexam\//.test(PATH) && !q('.type-name') && !!findByText(/^开始考试$/)); }
  // 用户真实点击"开始考试"/"再考一次"等 = 授权自动托管(跨标签 GM 标记;新标签 examContent 据此自动答题,无需先去设置勾选)
  const EXAM_ARM_KEY = 'sxz_exam_armed_v1', EXAM_ARM_MS = 180000;
  // 入口/重考按钮文案:examInfo 的「开始考试」与 examResult 的「再考一次」及各种重考措辞
  const EXAM_ARM_RE = /^(开始考试|再考一次|再考一次！?|重新考试|再次考试|重新开始考试|继续考试|重新作答)$/;
  function armExam() { try { GM_setValue(EXAM_ARM_KEY, Date.now()); } catch (e) {} }
  function isExamArmed() { try { return Date.now() - (+GM_getValue(EXAM_ARM_KEY, 0) || 0) < EXAM_ARM_MS; } catch (e) { return false; } }
  function installExamArm() {
    try {
      document.addEventListener('click', (e) => {
        try { if (!e.isTrusted) return; let n = e.target, d = 0; while (n && d++ < 5) { if (EXAM_ARM_RE.test((n.innerText || n.textContent || '').trim())) { armExam(); setNote('已托管结课考试 → 自动进入/确认/答题/交卷', 'ok'); break; } n = n.parentElement; } } catch (err) {}
      }, true);
    } catch (e) {}
  }
  // 考试页"交卷"按钮(.hand-exams-btn,与随堂测验 .submit-btn 不同)
  function examSubmitBtn() { return q('.hand-exams-btn') || findByText(/^交卷$/, 'button,div,span,p,a'); }
  // 考试页"下一题":首个 .subject-btn 通常是它;但 .subject-btn 也含"存疑"/"上一题",故按文字优先
  function examNextBtn() {
    const byText = qa('.subject-btn').filter(vis).find((e) => /^下一题$/.test((e.innerText || '').trim()));
    if (byText) return byText;
    const t = findByText(/^下一题$/, '.subject-btn,button,div,span');
    if (t) return t;
    // 兜底:.subject-btn 里排除"上一题/存疑/收藏"后的首个(末题可能无"下一题")
    return qa('.subject-btn').filter(vis).find((e) => !/上一题|存疑|收藏|标记|交卷/.test((e.innerText || '').trim())) || null;
  }
  // 答题卡:每个可点项含题号;返回 [{n, el, answered}]。兼容华为真实 .lift-list-items li("第36题 （1 分）")与常见答题卡命名。
  function examCards() {
    let items = qa('.lift-list-items li, .answer-card-item, .card-item, .answerSheet-item, .question-card-item, [class*="card"] [class*="item"]').filter(vis);
    if (!items.length) { // 兜底:含"第N题(可带分值)"或纯数字、可点的小元素
      items = qa('li,div,span,a,button').filter((e) => vis(e) && e.children.length <= 2 && /^(?:第?\s*\d{1,3}\s*题?(?:\s*[（(]\s*\d+(?:\.\d+)?\s*分\s*[）)])?)$/.test((e.innerText || '').trim()));
    }
    const seen = new Set(), out = [];
    items.forEach((el) => {
      const m = (el.innerText || '').trim().match(/(\d{1,3})/); if (!m) return;
      const n = +m[1]; if (n < 1 || n > 200 || seen.has(n)) return; seen.add(n);
      const childCls = [...el.querySelectorAll('i,span')].map((x) => x.className || '').join(' ');
      const cls = ' ' + (el.className || '') + ' ' + ((el.parentElement && el.parentElement.className) || '') + ' ' + childCls + ' ';
      const answered = /(answered|done|finished|completed|active-done|is-answered|has-answer|selected|green|right)/i.test(cls) && !/unanswered|undone/i.test(cls);
      out.push({ n, el, answered });
    });
    out.sort((a, b) => a.n - b.n);
    return out;
  }
  // 跳到第 n 题(用答题卡);等到 readQuestion().index===n 或超时(避开直接触发空 <a href=""> 默认导航)
  async function examGoto(n) {
    const card = examCards().find((c) => c.n === n); if (!card) return false;
    const clickTarget = (card.el.tagName === 'A' && card.el.parentElement && card.el.parentElement.tagName === 'LI') ? card.el.parentElement : card.el;
    clickReal(clickTarget);
    for (let i = 0; i < 12 && STATE.running && onExamPage(); i++) { await sleep(300); if (readQuestion().index === n) return true; }
    return readQuestion().index === n;
  }
  // 解析"剩余时间：HH:MM:SS"(或 MM:SS)→ 秒;读不到返回 null(读不到时不强制交卷)
  function examRemainSec() {
    const body = pageBodyText();
    const m = body.match(/剩余\s*时间[:：]?\s*(\d{1,2})\s*[:：]\s*(\d{1,2})(?:\s*[:：]\s*(\d{1,2}))?/);
    if (!m) { const m2 = body.match(/(\d{1,2})\s*:\s*(\d{2})\s*:\s*(\d{2})/); if (m2) return (+m2[1]) * 3600 + (+m2[2]) * 60 + (+m2[3]); return null; }
    return m[3] != null ? (+m[1]) * 3600 + (+m[2]) * 60 + (+m[3]) : (+m[1]) * 60 + (+m[2]);
  }
  // 考试"已答 X/Y":examContent 顶部"已答：X/50"。复用 readQuestion 解析(answered/total)。
  function examAnswered() { const r = readQuestion(); const m = pageBodyText().match(/已答[:：]?\s*(\d+)\s*\/\s*(\d+)/); return { a: m ? +m[1] : (r.answered || 0), t: m ? +m[2] : (r.total || 0) }; }
  const EXAM_SUBMIT_FLOOR = 90; // 剩余 < 90s 立即交卷
  function examTimeCritical() { const s = examRemainSec(); return s != null && s <= EXAM_SUBMIT_FLOOR; }
  const isExamGapQ = (qd) => !!(qd && (/填空/.test(qd.type) || (!qd.options.length && qd.gapInputs && qd.gapInputs.length > 0)));
  const isExamQAnswered = (qd) => isExamGapQ(qd)
    ? !!(qd.gapInputs && qd.gapInputs.length && qd.gapInputs.every((inp) => (inp.value || '').trim().length > 0))
    : !!(qd && qd.options && qd.options.some((o) => isSelStrict(o.el)));
  // 稳态读题(复用通用 readStableWith,兼容选择与填空题)
  const examReadStable = () => readStableWith(() => STATE.running && onExamPage());
  // 在【当前题】落点(兼容填空题与单/多/判断题)
  async function examPlaceAnswer(qd, want) {
    const myIdx = qd.index, myTotal = qd.total || 50;
    if (isExamGapQ(qd)) {
      const ok = await placeGapAnswers(myIdx, myTotal, want, '考试 ');
      await sleep(320); // 给平台 fillBlanksInputChange 与 handleAnsweredNum 留足更新窗口
      if (!ok) log('⚠ 考试填空落点校验失败 第' + myIdx + '题: 目标[' + want.join(' / ') + ']');
      return ok;
    }
    if (!(await placeChoiceAnswer(qd, want, { shouldContinue: () => STATE.running }))) return false;
    // 落点校验:实际选中 == 目标?不一致写日志(诊断"题库命中却选错/全A"问题)
    if (readQuestion().index === myIdx) {
      const placed = getOptionEls().map((it, idx) => (isSelStrict(it) ? letterOf(it, idx) : '')).filter(Boolean).sort();
      const ok = placed.length > 0 && placed.join('') === [...want].sort().join('');
      if (!ok) log('⚠ 落点校验失败 第' + myIdx + '题: 目标[' + want.join('') + '] 实选[' + placed.join('') + '] 选项=' + qd.options.map((o) => o.letter).join(''));
      return ok;
    }
    return false;
  }
  // 交卷确认弹窗里的"确认"按钮:明确排除"取消/继续作答/返回/放弃"(交卷框常是这俩并排,点错=没交上),也排除 .hand-exams-btn 自身
  function examConfirmBtn() {
    const norm = (e) => (e.innerText || e.textContent || '').replace(/\s+/g, '');
    const NO = /取消|继续作答|继续答题|返回|放弃|再想想|再检查|关闭|稍后|我再想/;
    const pool = qa('.ant-modal-confirm-btns button, .ant-modal-footer button, .ant-modal button, [class*=dialog] button, [class*=modal] button, [class*=popup] button, button, [class*=btn], span, div')
      .filter((e) => vis(e) && e.children.length <= 2 && !/hand-exams-btn/.test('' + (e.className || '')) && !NO.test(norm(e)));
    // 1) 严格主确认词:确定/确认(交卷/提交)、是、好的
    let ok = pool.find((e) => /^(确定|确认)(交卷|提交)?[!！]?$|^(交卷|提交|是的?|好的)$/.test(norm(e)));
    if (ok) return ok;
    // 2) 宽松:含"确认/确定"且含"交卷/提交"(可能带"(已答50/50)"等后缀)
    ok = pool.find((e) => /(确认|确定)[\s\S]{0,8}(交卷|提交)|(交卷|提交)[\s\S]{0,8}(确认|确定)/.test(norm(e)));
    if (ok) return ok;
    // 3) Ant/通用 modal 主按钮兜底
    return qa('.ant-modal-confirm-btns .ant-btn-primary, .ant-modal-footer .ant-btn-primary, .ant-modal .ant-btn-primary, [class*=modal] [class*=primary]')
      .filter((e) => vis(e) && !NO.test(norm(e)))[0] || null;
  }
  // 交卷 + 确认弹窗(复用统一确认等待流,点击一次确认后进入冷却窗口等待离开作答页/出成绩)
  async function examSubmit(reason) {
    setNote('交卷中(' + (reason || '完成') + ')…', 'busy');
    const examDone = () => {
      const body = pageBodyText();
      return !onExamPage() || /我的得分|考试结果|本次得分|已交卷|提交成功|您的得分|客观题正确题数/.test(body);
    };
    const res = await submitWithConfirmLoop({
      triggerSubmit: () => { const sb = examSubmitBtn(); if (sb) clickReal(sb); },
      findAndClickConfirm: () => { const ok = examConfirmBtn(); if (ok) { clickReal(ok); return true; } return false; },
      isDone: examDone,
      shouldContinue: () => STATE.running,
      onConfirmClick: (n) => setNote('交卷确认中…(' + n + ')', 'busy'),
    });
    const done = res.ok || !onExamPage();
    setNote(done ? '已交卷 ✓' : '⚠ 交卷确认未确认到,请手动点弹窗「确认交卷」', done ? 'ok' : 'err');
    return done;
  }
  // 答题卡兜底:仅补答主循环遗漏未遍历过的题目(已在做题阶段尝试并留空的题不再交卷前跳回重试)
  async function examFillUnanswered(answersByIdx, triedIdx) {
    const cards = examCards();
    if (!cards.length) return;
    for (const c of cards) {
      if (!STATE.running || !onExamPage()) return;
      if (examTimeCritical()) { await examSubmit('计时安全'); return; }
      if (c.answered) continue;
      if (triedIdx && triedIdx.has(c.n)) continue;
      if (!await examGoto(c.n)) continue;
      const qd = await examReadStable();
      const isGap = isExamGapQ(qd);
      if (!qd || (isGap ? (!qd.gapInputs || !qd.gapInputs.length) : !qd.options.length)) continue;
      if (isExamQAnswered(qd)) continue; // 已答(答题卡标记滞后)→ 跳过
      let want = answersByIdx[c.n];
      if (!hasTargetAnswer(want, isGap)) {
        if (triedIdx) triedIdx.add(c.n);
        const fLabel = '补答第' + c.n + '题 · ';
        setNote(fLabel + (CFG.answerSource === 'ai' ? 'AI 思考中…' : '题库搜索中…'), 'busy');
        const r = await getAnswer(qd, fLabel);
        examCountSrc(r.src, c.n);
        if (STATE.running && onExamPage() && readQuestion().index === c.n) want = normalizeWant(r.letters, isGap);
      }
      if (readQuestion().index !== c.n) continue;
      if (hasTargetAnswer(want, isGap)) {
        await examPlaceAnswer(qd, want);
        answersByIdx[c.n] = want;
      }
    }
  }

  // examInfo 入口页:脚本能自动处理"考试须知"模态(勾"我已阅读"+点"确定")和"风险提示"二次确认;
  // 但"开始考试"会经 window.open 新标签,合成点击被弹窗拦截 → 这步必须用户真实点击。
  // 处理"考试须知"模态(勾我已阅读+确定)与"已在别处打开"风险确认。处理了(或正等待)返回 true。examInfo 或考试标签内均可用。
  function handleExamNoticeOrRisk() {
    const modal = (q('.ant-modal') && /我已阅读|考试须知|防作弊|切屏/.test(q('.ant-modal').innerText || '') ? q('.ant-modal') : null) || qa('[class*=modal]').filter(vis).find((m) => /我已阅读|考试须知|防作弊|切屏/.test(m.innerText || ''));
    if (modal && vis(modal)) {
      const chkWrap = qa('label.ant-checkbox-wrapper, label', modal).find((l) => /我已阅读|已阅读|同意/.test(l.innerText || ''));
      const chkInput = (chkWrap && q('input.ant-checkbox-input, input[type=checkbox]', chkWrap)) || q('input.ant-checkbox-input, input[type=checkbox]', modal);
      if (chkInput && !chkInput.checked) { clickReal(chkWrap || chkInput); }
      const okBtn = qa('button, [class*=btn]', modal).filter(vis).find((b) => { const t = (b.innerText || '').replace(/\s+/g, ''); return /^(确定|确认|我已阅读并知晓|开始作答|进入考试)$/.test(t); });
      if (okBtn && !okBtn.disabled && !/disabled/i.test('' + okBtn.className)) { setNote('考试须知:已勾选 → 确定', 'busy'); clickReal(okBtn); }
      else setNote('考试须知:等可勾选/确定(倒计时)…', 'busy');
      return true;
    }
    const risk = qa('[class*=modal],[class*=confirm]').filter(vis).find((m) => /已在别处打开|是否确定|链接已/.test(m.innerText || ''));
    if (risk) { const ok = qa('button,[class*=btn]', risk).filter(vis).find((b) => /^(确定|确认|是)$/.test((b.innerText || '').replace(/\s+/g, ''))); if (ok) { setNote('风险确认 → 确定', 'busy'); clickReal(ok); } return true; }
    return false;
  }
  function handleExamInfo() {
    if (handleExamNoticeOrRisk()) return;
    setNote('结课考试入口:请【手动点击】「开始考试」(开新标签需真实点击);须知/答题/交卷脚本全自动', 'busy');
  }
  // 本场答题来源计数(题库优先验证 + 按题号去重汇总)。src: 已知正确/本地题库/云题库/AI/AI失败/题库未命中
  function examCountSrc(src, qIdx) {
    try {
      const k = ('' + src).split(':')[0] || '?';
      if (qIdx != null) {
        STATE.examSrcByIdx = STATE.examSrcByIdx || {};
        STATE.examSrcByIdx[qIdx] = k;
        const agg = {};
        Object.values(STATE.examSrcByIdx).forEach((v) => { agg[v] = (agg[v] || 0) + 1; });
        STATE.examSrcStat = agg;
      } else {
        STATE.examSrcStat = STATE.examSrcStat || {};
        STATE.examSrcStat[k] = (STATE.examSrcStat[k] || 0) + 1;
      }
    } catch (e) {}
  }
  function reportExamSrc(silentNote = false) {
    const s = STATE.examSrcStat || {};
    const bankN = (s['已知正确'] || 0) + (s['本地题库'] || 0) + (s['云题库'] || 0);
    const aiN = (s['AI'] || 0) + (s['AI失败'] || 0);
    const parts = ['已知正确', '本地题库', '云题库', 'AI', 'AI失败', '题库未命中'].filter((k) => s[k]).map((k) => k + ' ' + s[k]);
    log('结课考试来源统计: ' + (parts.join(' · ') || '无'));
    if (!silentNote) setNote('交卷完成 · 题库命中 ' + bankN + ' 题 / AI 解 ' + aiN + ' 题' + (parts.length ? '(' + parts.join(' · ') + ')' : ''), 'ok');
  }
  // 私有云题库健康与鉴权检查(复用 /stats,未配 URL 时直接返回 false)
  async function bankHealth() {
    if (!bankBase()) return false;
    const r = await bankTestConn(bankBase(), CFG.bankToken);
    return !!(r && r.ok);
  }
  // 答题前自检:确认 AI / 私有云题库 / 本地已知题库至少一个可用,否则暂停不答(避免大量留空废卷)
  async function examPreflight() {
    const haveKey = !!apiKey(), haveBankUrl = !!bankBase();
    const bankUp = haveBankUrl ? await bankHealth() : false;
    const hasLocal = Object.keys(KNOWN_BANK || {}).length > 0 || Object.keys(BANK || {}).length > 0;
    if (haveKey || bankUp || hasLocal) {
      log('考试自检 OK · 私有云库' + (haveBankUrl ? (bankUp ? '可达' : '不可达') : '未配置') + ' · AI' + (haveKey ? '有Key' : '无Key'));
      return true;
    }
    const why = [haveBankUrl ? ('私有云库不可达/Token错误') : '未配置私有云库', 'AI 无 Key'].join(' · ');
    setNote('⚠ 无可用答题来源(' + why + ')→ 已暂停未答,避免无法作答!请先配置 AI Key 或私有题库', 'err');
    return false;
  }

  async function solveExam() {
    if (STATE.examRunning) return; // 防重入
    if (!onExamPage()) { setNote('未在考试作答页', 'busy'); return; }
    if (!CFG.autoFinalTest && !isExamArmed()) { setNote('结课考试未托管(点「开始考试」或设置里开自动)', 'busy'); return; }
    STATE.examRunning = true; STATE.quizAbort = false;
    if (!(await examPreflight())) { STATE.examRunning = false; stop(true); return; } // 来源全不可用 → 暂停不答(保留错误提示)
    if (!STATE.examStartMs) STATE.examStartMs = Date.now(); // 答题用时基准(墙钟兜底)
    { const r0 = examRemainSec(); if (r0 != null) STATE.examTotalSec = Math.max(STATE.examTotalSec || 0, r0); } // 平台计时基准(取最大剩余≈总时长)
    // 考试独立对话(50 题一整场,逐题 push,失败无重测——靠满分罕见,以正确率为主)
    STATE.convo = [quizSystemMsg()]; STATE.convoNode = '__exam__'; STATE.correctByStem = STATE.correctByStem || {};
    const answersByIdx = {}, triedIdx = new Set();
    STATE.examSrcByIdx = {};
    STATE.examSrcStat = {}; // 本场来源计数(题库优先/AI 兜底);收尾 reportExamSrc 汇总
    const total0 = (readQuestion().total) || 50;
    setNote('结课考试开始(共 ' + total0 + ' 题)…', 'busy');
    try {
      let guard = 0, lastIdx = -1, same = 0, lastExamTurnAt = 0;
      while (STATE.running && onExamPage() && guard++ < total0 * 3 + 20) {
        // —— 计时安全:每轮先查剩余时间,临界立即交卷 ——
        if (examTimeCritical()) { setNote('剩余时间 < ' + EXAM_SUBMIT_FLOOR + 's → 立即交卷', 'err'); await examSubmit('计时安全'); STATE.examRunning = false; return; }
        const qd = await examReadStable();
        const isGap = isExamGapQ(qd);
        if (!qd || (isGap ? (!qd.gapInputs || !qd.gapInputs.length) : !qd.options.length)) { await sleep(500); continue; }
        const myIdx = qd.index, myTotal = qd.total || total0;
        const exLabel = '考试 第' + myIdx + '/' + myTotal + '题 · ' + qd.type + ' · ';
        setNote(exLabel + (bankBase() ? '题库搜索中…' : 'AI 思考中…'), 'busy');
        // 已答则不重复求解(答题卡跳回已答题/重入时),兼容选择与填空题
        if (!isExamQAnswered(qd)) {
          triedIdx.add(myIdx);
          const { letters, src } = await getAnswer(qd, exLabel); // 题库优先(本地→云),搜不到才 AI;label → 状态栏分「搜索中/思考中」
          examCountSrc(src, myIdx);
          if (!STATE.running || !onExamPage()) break;
          if (readQuestion().index !== myIdx) continue; // await 后题已变 → 丢弃重读
          const want = normalizeWant(letters, isGap);
          const hasAns = hasTargetAnswer(want, isGap);
          setNote('考试 第' + myIdx + '/' + myTotal + '题 → ' + (hasAns ? want.join(isGap ? ' / ' : '') : '留空') + ' (' + src + ')', 'busy');
          if (hasAns) {
            await examPlaceAnswer(qd, want);
            answersByIdx[myIdx] = want;
          }
        } else {
          answersByIdx[myIdx] = answersByIdx[myIdx] || (isGap
            ? qd.gapInputs.map((inp) => (inp.value || '').trim())
            : qd.options.filter((o) => isSelStrict(o.el)).map((o) => o.letter));
        }
        // —— 推进:所有题型都需点"下一题",并保持 >= 600ms 间隔防 500ms trailing 误翻多题 ——
        if (myIdx >= myTotal) break; // 末题 → 出循环走交卷
        const nb = examNextBtn();
        if (nb) {
          const r = await turnNextWithThrottle(lastExamTurnAt, () => clickReal(nb), myIdx, () => STATE.running && onExamPage(), 8, 320, false);
          lastExamTurnAt = r.turnedAt;
        } else {
          if (!await examGoto(myIdx + 1)) { setNote('找不到「下一题」,用答题卡推进', 'busy'); }
          lastExamTurnAt = Date.now();
        }
        // 卡题保护
        const ni = onExamPage() ? readQuestion().index : -1;
        if (ni !== -1 && ni === lastIdx) { if (++same >= 3) { setNote('题号卡在第' + ni + '题 → 改用答题卡补全', 'err'); break; } } else { same = 0; lastIdx = ni; }
      }
      if (!STATE.running || !onExamPage()) { STATE.examRunning = false; return; }
      // —— 答题卡兜底:仅补答未遍历过的遗漏题,不再重复重试做题阶段已失败的题目 ——
      setNote('逐题作答完,核对答题卡补全遗漏题…', 'busy');
      await examFillUnanswered(answersByIdx, triedIdx);
      if (!STATE.running || !onExamPage()) { STATE.examRunning = false; return; }
      // —— 交卷前最终校验:若仍有未遍历的漏题且时间充裕再补漏一次 ——
      let fin = examAnswered();
      if (fin.t && fin.a < fin.t && !examTimeCritical()) { await examFillUnanswered(answersByIdx, triedIdx); fin = examAnswered(); }
      // —— 防大片留空废卷 + 留空待人工补答保护 ——
      const ss = STATE.examSrcStat || {};
      const okN = (ss['已知正确'] || 0) + (ss['本地题库'] || 0) + (ss['云题库'] || 0) + (ss['AI'] || 0);
      const failN = (ss['AI失败'] || 0) + (ss['题库未命中'] || 0);
      const attempted = okN + failN;
      const totalN = attempted || fin.t || total0 || 50;
      const blankCards = examCards().filter((c) => !c.answered).map((c) => c.n);
      const blankCount = Math.max(blankCards.length, (fin.t && fin.a < fin.t) ? (fin.t - fin.a) : 0);
      if (attempted > 0 && okN < Math.ceil(attempted * 0.4)) {
        reportExamSrc(true);
        setNote('⚠ 仅 ' + okN + '/' + totalN + ' 题来自题库/AI(疑似来源失效)→ 已留空不自动交卷。检查 Tampermonkey 跨域权限/AI Key 后重做或手动补答', 'err');
        stop(true); STATE.examRunning = false; return;
      }
      if ((blankCount > 0 || failN > 0) && !examTimeCritical()) {
        reportExamSrc(true);
        const hintNums = blankCards.length ? ('(第' + blankCards.slice(0, 8).join('、') + (blankCards.length > 8 ? ' 等' : '') + '题)') : '';
        setNote('⚠ 有 ' + (blankCount || failN) + ' 题 AI/题库未答已留空' + hintNums + ' → 暂不自动交卷，请在左侧答题卡核对补答后手动交卷', 'err');
        stop(true); STATE.examRunning = false; return;
      }
      // —— 答题用时不足 10 分钟:等够再自动交(用户可随时手动交)——
      const MIN_SEC = 600;
      const elapsedSec = () => { const r = examRemainSec(); if (r != null) STATE.examTotalSec = Math.max(STATE.examTotalSec || 0, r); return (STATE.examTotalSec && r != null) ? (STATE.examTotalSec - r) : (STATE.examStartMs ? (Date.now() - STATE.examStartMs) / 1000 : MIN_SEC); };
      while (elapsedSec() < MIN_SEC && STATE.running && onExamPage() && !examTimeCritical()) {
        const e = Math.max(0, elapsedSec() | 0);
        setNote('答案已全部填好 · 按规则等够 10 分钟用时再交卷(已用 ' + fmtClock(e) + '/10:00,可手动交)', 'busy');
        await sleep(2000);
      }
      if (!STATE.running || !onExamPage()) { STATE.examRunning = false; return; } // 等待期间用户手动交了/暂停了/离开了
      await examSubmit(fin.a >= fin.t ? '全部作答完成' : '尽力作答');
      STATE.examStartMs = 0; STATE.examTotalSec = 0; // 交完清计时基准
      reportExamSrc(); // 本场来源汇总:题库命中 X / AI 解 Y(题库优先验证 + 统计 AI 解题数)
      await maybeHarvestExam(); // 若已进入带 examResultId 的结果页则立即核验安全入库
    } catch (e) { log('solveExam err', e); setNote('考试异常:' + (e && e.message), 'err'); }
    finally { STATE.examRunning = false; }
  }

  // ===== 结课考试核验安全入库（仅全对满分题，按 examResultId 幂等防重） =====
  function getExamResultIdFromUrl() {
    try {
      const qs = '' + (location.search || '');
      if (typeof URLSearchParams === 'function') return (new URLSearchParams(qs)).get('examResultId') || '';
      const m = qs.match(/(?:^|[?&])examResultId=([^&#]+)/i);
      return m ? decodeURIComponent(m[1]) : '';
    } catch (e) { return ''; }
  }
  function getIexamHeaders() {
    const h = { 'sxz-lang': 'zh_CN' };
    try {
      const m = (document.cookie || '').match(/(?:^|;\s*)access_token=([^;]+)/);
      if (m && m[1]) h.authorization = 'Bearer ' + m[1];
    } catch (e) {}
    try {
      const tid = localStorage.getItem('tenantId') || localStorage.getItem('tenant_id') || (location.pathname.match(/\/iexam\/(\d+)/) || [])[1] || '';
      if (tid) { h.tenantid = tid; h.tenant_id = tid; }
      const uid = localStorage.getItem('user_id'); if (uid) h.user_id = uid;
      const uuid = localStorage.getItem('uuid'); if (uuid) h.uuid = uuid;
    } catch (e) {}
    return h;
  }
  function extractVerifiedExamItems(data) {
    if (!data || Number(data.answerDetailsFlag) === -1 || !Array.isArray(data.subjectList)) {
      return { skipped: true, items: [] };
    }
    const TYPE_MAP = { 1: '判断题', 2: '单选题', 3: '多选题', 6: '填空题' };
    const items = [];
    const seen = new Set();
    data.subjectList.forEach((s) => {
      if (!s) return;
      const subScore = Number(s.subjectScore);
      const usrScore = Number(s.userScore);
      // 严禁收录错题与半对题(answerRight=2 且 userScore<subjectScore)
      if (Number(s.answerRight) !== 1 || !(subScore > 0) || !(usrScore >= subScore)) return;
      const qtype = TYPE_MAP[Number(s.subjectType)] || '';
      if (!qtype) return;
      const stem = cleanQuestionStem(s.subjectTitle || '');
      if (normStem(stem).length < 4) return;
      let texts = [];
      if (qtype === '填空题') {
        if (Array.isArray(s.fillBlankVOList) && s.fillBlankVOList.length) {
          texts = [...s.fillBlankVOList]
            .sort((a, b) => (+(a && a.index) || 0) - (+(b && b.index) || 0))
            .map((b) => ('' + ((b && b.userAnswer) || '')).trim());
        } else if (typeof s.answer === 'string' && s.answer.trim()) {
          try {
            const arr = JSON.parse(s.answer);
            if (Array.isArray(arr)) texts = arr.map((x) => ('' + ((x && x.answer) || '')).trim());
          } catch (e) {}
        }
        if (!texts.length || texts.some((t) => !t)) return;
      } else {
        const opts = Array.isArray(s.subjectOptionVOList) ? s.subjectOptionVOList : [];
        if (qtype === '判断题' && !opts.length) {
          const a = String(s.answer == null ? '' : s.answer).trim();
          texts = a === '1' ? ['正确'] : (a === '0' ? ['错误'] : []);
        } else {
          const rawIds = String(s.answer || '').split(/[&,\s]+/).map((x) => x.trim()).filter(Boolean);
          if (!rawIds.length) return;
          const byOptId = new Map();
          opts.forEach((o) => {
            if (o && o.optionId != null) {
              const txt = ('' + (o.optionTitle || '')).replace(/<[^>]+>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/\s+/g, ' ').trim().replace(/^[A-Z][\.、．\s]+/, '').trim();
              if (txt) byOptId.set(String(o.optionId), txt);
            }
          });
          texts = rawIds.map((id) => byOptId.get(id) || '').filter(Boolean);
          if (texts.length !== rawIds.length) return;
        }
      }
      const normEntry = normalizeBankEntry(stem, qtype, texts);
      if (!normEntry.ok) return;
      const dedupKey = `${normEntry.sk}|${normEntry.qtype}|${normEntry.sig}`;
      if (seen.has(dedupKey)) return;
      seen.add(dedupKey);
      items.push({ stem: normEntry.stem, qtype: normEntry.qtype, texts: normEntry.texts });
    });
    return { skipped: false, items };
  }
  function fetchExamDetailsJson(examResultId) {
    const url = (location.origin && location.origin !== 'null' ? location.origin : 'https://talent.shixizhi.huawei.com')
      + '/api/iexam/api/iexam/useranswer/v1/examResults/answerDetails/' + encodeURIComponent(examResultId);
    const headers = getIexamHeaders();
    return new Promise((resolve) => {
      if (typeof GM_xmlhttpRequest === 'function') {
        let settled = false;
        const done = (v) => { if (!settled) { settled = true; resolve(v); } };
        const timer = setTimeout(() => done(null), 6500);
        try {
          GM_xmlhttpRequest({
            method: 'GET', url, headers, timeout: 6000,
            onload: (r) => {
              clearTimeout(timer);
              try {
                if (!r || r.status >= 400) return done(null);
                const j = JSON.parse(r.responseText || '{}');
                done(j && j.code === 200 && j.data ? j.data : null);
              } catch (e) { done(null); }
            },
            onerror: () => { clearTimeout(timer); done(null); },
            ontimeout: () => { clearTimeout(timer); done(null); },
            onabort: () => { clearTimeout(timer); done(null); },
          });
          return;
        } catch (e) { clearTimeout(timer); }
      }
      if (typeof fetch === 'function') {
        fetch(url, { headers, credentials: 'include' })
          .then((r) => (r.ok ? r.json() : null))
          .then((j) => resolve(j && j.code === 200 && j.data ? j.data : null))
          .catch(() => resolve(null));
      } else resolve(null);
    });
  }
  async function maybeHarvestExam(forceId) {
    const examResultId = '' + (forceId || getExamResultIdFromUrl() || '').trim();
    if (!examResultId) return { ok: false, skipped: true, reason: 'no_id' };
    if (HARVESTED_EXAMS[examResultId] || STATE._harvestingExamId === examResultId) {
      return { ok: true, skipped: true, cached: HARVESTED_EXAMS[examResultId] || null };
    }
    STATE._harvestingExamId = examResultId;
    try {
      const data = await fetchExamDetailsJson(examResultId);
      if (!data) return { ok: false, skipped: false, reason: 'fetch_failed' };
      const { skipped, items } = extractVerifiedExamItems(data);
      if (skipped) {
        HARVESTED_EXAMS[examResultId] = { ts: Date.now(), skipped: true, count: 0 };
        pruneAndSaveMap(HARVESTED_EXAMS, HARVEST_K, 300);
        return { ok: true, skipped: true, count: 0 };
      }
      let localAdded = 0;
      items.forEach((it) => { if (knownSet(it.stem, it.qtype, it.texts)) localAdded++; });
      const remoteRes = items.length ? await bankRemoteAddBatch(items) : { skipped: true, sent: 0 };
      HARVESTED_EXAMS[examResultId] = { ts: Date.now(), count: items.length, added: localAdded };
      pruneAndSaveMap(HARVESTED_EXAMS, HARVEST_K, 300);
      if (items.length) {
        const msg = `结课已核验收录 ${items.length} 题(本地+${localAdded}${bankBase() ? '/云+' + (remoteRes.sent || 0) : ''}) ✓`;
        STATE._lastHarvestNoteAt = Date.now();
        setNote(msg, 'ok');
      }
      return { ok: true, skipped: false, count: items.length, localAdded, remoteSent: remoteRes.sent || 0 };
    } catch (e) {
      return { ok: false, skipped: false, reason: e && e.message };
    } finally {
      if (STATE._harvestingExamId === examResultId) STATE._harvestingExamId = '';
    }
  }

  /* ---------- 课件/文档/图文:翻页、滚动浏览与完成确认 ---------- */
  function cwDoc() {
    try {
      const f = q('iframe[src*="edm3client"]') || q('iframe[src*="/preview"]') || q('iframe[src*="/static/index.html"]') || q('iframe');
      return f && f.contentDocument;
    } catch (e) {
      return null;
    }
  }
  function cwScroller(doc) {
    if (!doc) return null;
    let best = null, bh = 0;
    qa('*', doc).forEach((e) => {
      const d = e.scrollHeight - e.clientHeight;
      if (d > bh && e.clientHeight > 100) { bh = d; best = e; }
    });
    return best;
  }
  function hostScroller() {
    const list = [
      q('.learn-content-main-overflow'),
      q('#innerContent'),
      q('.content-style-graphic'),
      q('.content-style'),
      q('#myBtn'),
      q('.content-document'),
      q('.courseware-wrapper'),
      q('.contentArea'),
      q('.test-content'),
      q('.kltCourse-study-container'),
      q('[class*="document-content"]'),
      q('[class*="courseware"]'),
      q('[class*="preview"]'),
      q('[class*="pdf"]'),
    ].filter(Boolean);
    for (const el of list) {
      if (el.scrollHeight - el.clientHeight > 20 && el.clientHeight > 80) return el;
    }
    let best = null, bh = 20;
    qa('*').forEach((e) => {
      if (!vis(e) || e.clientHeight < 80) return;
      const d = e.scrollHeight - e.clientHeight;
      if (d > bh && !/catalog|tree|menu|sidebar|nav|sxz/i.test(e.className || '' + e.id)) {
        bh = d;
        best = e;
      }
    });
    return best;
  }
  function jumpPageByInput(doc, totalPage) {
    if (!doc || !totalPage) return false;
    const pageInputs = qa('input[class*="page"], input[type="number"], .footer-page input', doc);
    if (!pageInputs.length) return false;
    try {
      const inp = pageInputs[0];
      const win = doc.defaultView || window;
      if (typeof inp.focus === 'function') inp.focus();
      const valSetter = Object.getOwnPropertyDescriptor((win.HTMLInputElement || HTMLInputElement).prototype, 'value')?.set;
      if (valSetter) valSetter.call(inp, totalPage);
      else inp.value = totalPage;
      inp.dispatchEvent(new win.Event('input', { bubbles: true }));
      inp.dispatchEvent(new win.Event('change', { bubbles: true }));
      ['keydown', 'keypress', 'keyup'].forEach((type) => {
        inp.dispatchEvent(new win.KeyboardEvent(type, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
      });
      return true;
    } catch (e) { return false; }
  }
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

    const m2 = bodyText.match(/第?\s*(\d+)\s*页?\s*[\/共]\s*(\d+)\s*页?/);
    if (m2) return { cur: +m2[1], total: +m2[2] };

    return null;
  }
    // 课件“直达末页/末尾”按钮 (核心支持: toRight3.svg)
    // 课件“直达末页/末尾”按钮 (核心支持: toRight3.svg 及各类末页按钮)
  function cwLastBtn(doc) {
    if (!doc) return null;
    try {
      // 优先通过精准属性命中 (img.footer-icon 及所有含有 toRight3 的元素)
      const hit = doc.querySelector(
        'img.footer-icon[src*="toRight3"], [src*="toRight3"], ' +
        'img.footer-icon[src*="toEnd"], [src*="toEnd"], ' +
        '[class*="toRight3"], [class*="toEnd"], [class*="last-page"], ' +
        '[title*="末页"], [title*="最后一页"], [aria-label*="末页"], [aria-label*="最后一页"]'
      );
      if (hit) return hit;
      return qa('img.footer-icon, img, button, [class*="btn"], span, a, div', doc).find((el) => {
        if (!vis(el)) return false;
        const src = el.src || (el.getAttribute && el.getAttribute('src')) || '';
        const title = el.title || (el.getAttribute && el.getAttribute('title')) || '';
        const aria = (el.getAttribute && el.getAttribute('aria-label')) || '';
        return /toRight3|toEnd|lastPage/i.test(src) || /^(末页|最后一页|>>|»|跳到末尾)$/.test((el.innerText || el.textContent || title || aria).trim());
      }) || null;
    } catch (e) {
      return null;
    }
  }

  function cwNextBtn(doc) {
    if (!doc) return null;
    try {
      // 匹配所有 toRight 变体(包括无点、不同hash编号)，去除了原先写死的点号限制
      return doc.querySelector('img.footer-icon[src*="toRight"]:not([class*="disable"]):not([class*="disabled"]), [class*="toRight"]:not([class*="disable"]):not([class*="disabled"]), [class*="arrow-right"], [class*="next-btn"], [class*="nextPage"], [class*="page-next"], [title*="下一页"], [aria-label*="下一页"], .anticon-right') ||
        qa('button, [class*="btn"], span, a, div', doc).find((el) => vis(el) && el.children.length === 0 && /^(下一页|下一张|>|»)$/.test((el.innerText || el.textContent || '').trim()));
    } catch (e) {
      return null;
    }
  }
  function clickReadDoneBtns(doc) {
    const scopes = [doc, document].filter(Boolean);
    for (const scope of scopes) {
      qa('button, [class*="btn"], span, a, div, p', scope).forEach((el) => {
        if (!vis(el) || el.children.length > 2) return;
        const t = (el.innerText || el.textContent || '').replace(/\s+/g, '');
        if (/^(完成学习|已阅读|完成阅读|我已阅读|确认完成|标记完成|我知道了|开始学习|立即学习)$/.test(t)) {
          clickReal(el);
        }
      });
    }
  }
  function jumpScrollToBottom(sc) {
    if (!sc) return;
    try {
      const max = Math.max(0, sc.scrollHeight - sc.clientHeight);
      if (max > 0) {
        const oldBehavior = sc.style.scrollBehavior;
        sc.style.scrollBehavior = 'auto';
        if (typeof sc.scrollTo === 'function') {
          sc.scrollTo({ top: max, behavior: 'instant' });
        }
        sc.scrollTop = max;
        sc.dispatchEvent(new Event('scroll', { bubbles: true }));
        if (oldBehavior) sc.style.scrollBehavior = oldBehavior;
      }
    } catch (e) {}
  }

  function jumpWindowToBottom() {
    try {
      const docEl = document.documentElement || document.body;
      const max = Math.max(0, docEl.scrollHeight - window.innerHeight);
      if (max > 0) {
        const oldBehavior = docEl.style.scrollBehavior;
        docEl.style.scrollBehavior = 'auto';
        window.scrollTo({ top: max, behavior: 'instant' });
        docEl.scrollTop = max;
        window.dispatchEvent(new Event('scroll'));
        if (oldBehavior) docEl.style.scrollBehavior = oldBehavior;
      }
    } catch (e) {}
  }
  function exposeImages(doc) {
    const scopes = [doc, document].filter(Boolean);
    for (const scope of scopes) {
      qa('img', scope).forEach((img) => {
        try {
          if (img.scrollIntoViewIfNeeded) img.scrollIntoViewIfNeeded();
          else img.scrollIntoView({ block: 'nearest' });
        } catch (e) {}
      });
    }
  }
  function exposeGraphicBottom() {
    try {
      if (!IS_TOP) window.parent.postMessage({ __taoke: 'scrollHost', __sxz: 'scrollHost' }, '*');
    } catch (e) {}
    try {
      const over = q('.learn-content-main-overflow') || q('#innerContent');
      if (over && Math.abs(over.scrollTop - (over.scrollHeight - over.clientHeight)) > 15) jumpScrollToBottom(over);
      const g = q('.content-style-graphic') || q('.content-style') || q('#myBtn');
      if (g) {
        if (Math.abs(g.scrollTop - (g.scrollHeight - g.clientHeight)) > 15) jumpScrollToBottom(g);
        const r = g.getBoundingClientRect ? g.getBoundingClientRect() : null;
        if (r && r.height > 0 && r.bottom > window.innerHeight - 6) g.scrollIntoView({ block: 'end' });
      }
    } catch (e) {}
  }

  // 返回 true=已翻完可前进;false=未完成/中途跳节(不要 advance)
  async function doCourseware() {
    const startNode = currentNodeText();
    setNote('课件/文档秒过:直跳底部…', 'busy');
    // 1. 等 edm3 查看器/主页面容器/滚动条/图片加载 (最多 ~3s)
    let doc = null, nb = null, sc = null, hsc = null, waited = 0;
    while (STATE.running && currentNodeText() === startNode && waited < 3000) {
      doc = cwDoc(); nb = doc && cwNextBtn(doc); sc = doc && cwScroller(doc); hsc = hostScroller();
      const hasImg = qa('img', doc || document).length > 0;
      const hasPage = !!(doc && doc.body && /\d+\s*\/\s*\d+/.test(doc.body.innerText || ''));
      if (nb || sc || hsc || hasImg || hasPage) break;
      await sleep(300); waited += 300;
    }
    if (currentNodeText() !== startNode) return false;
    doc = cwDoc(); nb = doc && cwNextBtn(doc); sc = doc && cwScroller(doc); hsc = hostScroller();

    // 2. 存在翻页按钮时，优先点击直达末页按钮(如 toRight3)，实现 0 延迟一次性到底
    let lastBtn = doc && cwLastBtn(doc);
    let jumped = false;
    let guardLast = 0;
    while (STATE.running && currentNodeText() === startNode && guardLast++ < 8) {
      if (!lastBtn && doc) lastBtn = cwLastBtn(doc);
      const p = cwPageInfo(doc);
      if (p && p.total > 1 && p.cur >= p.total) {
        jumped = true;
        setNote('已成功直达最后一页(' + p.cur + '/' + p.total + ') ✓', 'ok');
        break;
      }
      if (lastBtn) {
        setNote('点击末页按钮(toRight3)，直达末尾…', 'busy');
        clickTargetAndParent(lastBtn);
      }
      await sleep(250);
    }

    if (nb && !jumped) {
      const p = doc && cwPageInfo(doc);
      if (p && p.total > 1 && jumpPageByInput(doc, p.total)) {
        await sleep(180);
        const p2 = cwPageInfo(doc);
        if (p2 && p2.cur >= p2.total) jumped = true;
      }
      if (!jumped) {
        let guard = 0, stuck = 0, last = -1;
        while (STATE.running && currentNodeText() === startNode && guard++ < 150) {
          const p = cwPageInfo(doc);
          setNote('课件快翻 ' + (p ? p.cur + '/' + p.total : '…') + ' 页', 'busy');
          if (p && p.cur >= p.total) break;
          const b = cwNextBtn(doc); if (!b) break;
          b.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: W }));
          await sleep(120);
          const c = (cwPageInfo(doc) || {}).cur ?? -1;
          if (c === last) { if (++stuck >= 5) break; } else { stuck = 0; last = c; }
        }
      }
      const f = cwPageInfo(doc);
      setNote('课件已翻完 ' + (f ? f.cur + '/' + f.total : '') + ' 页', 'ok');
    }

    // 3. 子帧/iframe 内部与宿主页面容器直接秒跳底部，并请求外层露出 iframe 底部以激活 IntersectionObserver
    if (sc) jumpScrollToBottom(sc);
    if (hsc) jumpScrollToBottom(hsc);
    jumpWindowToBottom();
    exposeImages(doc);
    exposeGraphicBottom();

    // 4. 自动点击"完成学习"/"我已阅读"等确认按钮
    clickReadDoneBtns(doc);
    await sleep(300);

    // 5. 等待左侧目录标记完成(普通文档/edm3 通常 0.5~2s 打勾;纯图文 graphic 需曝光底边约 1s~25s)
    const curNodeEl = getCurrentNodeEl();
    const curRef = curNodeEl ? nodeIconRef(curNodeEl) : '';
    const isGraphic = /icon-catalog-graphic/i.test(curRef) && !nb && !q('iframe[src*="edm3client"]');
    const maxWaitLoops = isGraphic ? 28 : 10;
    const waitStepMs = isGraphic ? 1000 : 500;
    for (let w = 0; w < maxWaitLoops && STATE.running && currentNodeText() === startNode; w++) {
      clickReadDoneBtns(doc);
      if (currentNodeDone()) break;
      setNote(isGraphic ? `纯图文节,等平台记入完成(${w + 1}/${maxWaitLoops}s)…` : '已翻到底部,等目录标记完成(对勾)…', 'busy');
      // 只有在离底部超过15px时才补跳，已触底则绝不重复滚动，避免画面抖动
      if (sc && Math.abs(sc.scrollTop - (sc.scrollHeight - sc.clientHeight)) > 15) jumpScrollToBottom(sc);
      if (hsc && Math.abs(hsc.scrollTop - (hsc.scrollHeight - hsc.clientHeight)) > 15) jumpScrollToBottom(hsc);
      if (isGraphic && w % 3 === 0) exposeGraphicBottom();
      await sleep(waitStepMs);
    }

    setNote(currentNodeDone() ? '已完成 ✓ → 下一讲' : '已翻到底部 → 下一讲', 'ok');
    await sleep(300);
    return currentNodeText() === startNode;
  }

  /* ---------- 弹窗自动确认 ---------- */
  function autoConfirm() {
    if (STATE._submitting) return false;
    const now = Date.now();
    if (now - (STATE._lastAutoConfirmAt || 0) < 1200) return false;
    for (const el of qa('button,.btn,[class*="btn"],span,a,div,p')) {
      if (!vis(el) || el.children.length > 2) continue;
      const t = (el.innerText || el.textContent || '').replace(/\s+/g, ''); // 去空格:平台按钮常是"确 认""继 续学习"
      if (!/^(继续(学习|播放)?|我知道了|知道了|确定|确认|确认提交|好的|继续|是)$/.test(t)) continue;
      let p = el, d = 0, dialogBox = null;
      while (p && d++ < 8) {
        if (/dialog|modal|popup|mask|messagebox|el-message|layer|confirm/i.test('' + (p.className || '')) || (p.getAttribute && p.getAttribute('role') === 'dialog')) {
          dialogBox = p; break;
        }
        p = p.parentElement;
      }
      if (!dialogBox) continue;
      const dialogTxt = dialogBox.innerText || dialogBox.textContent || '';
      // 80% 进度评价引导弹窗直接点「取消」关闭，不弹写评价窗打断刷课
      if (/快来评价|学习进度已超过/.test(dialogTxt)) {
        const cancelEl = qa('button,.btn,[class*="btn"],span,a,div', dialogBox).find((b) => vis(b) && b.children.length <= 2 && /^(取消|暂不|以后再说|关闭)$/.test((b.innerText || b.textContent || '').replace(/\s+/g, '')));
        const cancelBtn = resolveDialogActionBtn(cancelEl);
        if (cancelBtn) { STATE._lastAutoConfirmAt = now; clickReal(cancelBtn); return true; }
        continue;
      }
      const target = resolveDialogActionBtn(el);
      if (!target) continue;
      STATE._lastAutoConfirmAt = now;
      clickReal(target);
      return true;
    }
    return false;
  }

  /* ---------- 引擎主循环 ---------- */
  function tick() {
    if (!STATE.running) return;
    try { findVideos().forEach(driveVideo); poke(); if (!autoEvaluate() && !STATE._submitting) autoConfirm(); if (!STATE.busy) progress(); } catch (e) { log('tick err', e); }
    pushState();
  }
  async function progress() {
    STATE.busy = true;
    try {
      // 结课考试复盘/答题详情(只读,examContent 路由但每题含"正确答案"/"我的得分")— 自动核验全对题安全入库,绝不作答
      if (isExamReviewPage()) {
        const eid = getExamResultIdFromUrl();
        if (eid && !HARVESTED_EXAMS[eid] && !STATE._harvestingExamId) maybeHarvestExam(eid);
        const h = eid && HARVESTED_EXAMS[eid];
        const msg = '结课考试复盘页(只读)' + (h && h.count ? ` · 已核验入库 ${h.count} 题` : '') + ' · 重考请点「再考一次」';
        if (!(STATE._lastHarvestNoteAt && Date.now() - STATE._lastHarvestNoteAt < 5000) && STATE.note !== msg) setNote(msg, 'busy');
        return;
      }
      // —— 结课考试(独立 examContent 标签,无目录树)优先处理 ——
      // 考试标签(examContent)上题目还没出(须知/风险弹窗阻塞):托管时自动处理须知/确认
      if (/\/examContent/.test(location.pathname) && !onExamPage() && (CFG.autoFinalTest || isExamArmed())) {
        armExam(); if (handleExamNoticeOrRisk()) return; setNote('考试加载中(等题目)…', 'busy'); return;
      }
      if (onExamPage()) {
        if (!CFG.autoFinalTest && !isExamArmed()) { setNote('结课考试页 · 未托管(从入口点「开始考试」或设置开自动)', 'busy'); return; }
        armExam(); // 续期 arm 标记,防 3 分钟窗口在长考试中过期
        if (!STATE.examRunning) await solveExam(); // solveExam 内部自带 50 题循环;跑完即停
        return;
      }
      if (onExamInfoPage()) { if (CFG.autoFinalTest || isExamArmed()) handleExamInfo(); else setNote('结课考试入口 · 点「开始考试」即自动托管(进入/确认/答题/交卷)', 'busy'); return; } // 开新标签需用户真实点
      if (onExamResultPage()) {
        const eid = getExamResultIdFromUrl();
        if (eid && !HARVESTED_EXAMS[eid] && !STATE._harvestingExamId) maybeHarvestExam(eid);
        const h = eid && HARVESTED_EXAMS[eid];
        const msg = '结课考试结果页' + (h && h.count ? `(已核验收录 ${h.count} 题)` : '') + ' · 点「再考一次」即自动托管重考(进入/确认/答题/交卷全自动)';
        const kind = isExamArmed() ? 'ok' : 'busy';
        if (!(STATE._lastHarvestNoteAt && Date.now() - STATE._lastHarvestNoteAt < 5000) && (STATE.note !== msg || STATE.noteKind !== kind)) setNote(msg, kind);
        return;
      } // 点再考一次→arm→新考试页自动托管
      const node = currentNodeText();
      if (node !== STATE.curNode) { STATE.curNode = node; STATE._endAt = 0; STATE._nodeChangedAt = Date.now(); STATE._courseDoneSentAt = 0; STATE._courseFinished = false; } // 节点变化(自动切换 or 用户手动跳节)→ 重置每节状态
      if (STATE._courseFinished || (STATE._courseDoneSentAt && Date.now() - STATE._courseDoneSentAt < 8000)) return;
      const type = detectType();
      if (type === 'final') { setNote('结课测试默认不自动 → 暂停', 'busy'); stop(); return; }
      if (type === 'loading') { setNote('页面加载中…', 'busy'); return; }
      // 不再用中央"就绪门槛"(它会卡在"加载中");改为各处理器内部自行等加载,未就绪下一拍重试。
      if (type === 'video') {
        const v = findVideos()[0];
        if (!v) { setNote('视频加载中…', 'busy'); return; } // 等 video 出现,下一拍重试
        const dur = v.duration;
        if (!dur || !isFinite(dur) || dur <= 0) { setNote('视频加载中…', 'busy'); return; }
        if (Date.now() - Math.max(STATE._nodeChangedAt || 0, STATE._lastAdvanceAt || 0) < 2000 && (v.ended || v.currentTime >= dur - 0.6)) {
          setNote('切换新小节，等待播放器复位…', 'busy');
          return;
        }
        if (CFG.videoFast) {
          seekToNearEnd(v);
          if (v.paused && !v.ended && v.readyState >= 2) { const p = v.play(); if (p && p.catch) p.catch(() => {}); }
        }
        if (CFG.autoNext) {
          const atEnd = v.ended || (dur && isFinite(dur) && v.currentTime >= dur - 0.6); // 播到真正结束
          if (atEnd) {
            if (!STATE._endAt) { STATE._endAt = Date.now(); setNote('视频播完,等目录标记完成(对勾)…', 'busy'); }
            if (currentNodeDone()) { STATE._endAt = 0; setNote('已完成 ✓ → 下一讲', 'ok'); await advance(); }            // 真出对勾才切
            else if (Date.now() - STATE._endAt > 8000) { STATE._endAt = 0; setNote('已播完 → 下一讲'); await advance(); } // 兜底最多等8s
          } else { STATE._endAt = 0; setNote(CFG.videoFast ? '视频秒过:已拖至结尾…' : '视频播放中…', 'busy'); }
        }
      } else if (type === 'courseware') {
        const done = await doCourseware();
        if (done && STATE.running && CFG.autoNext && currentNodeText() === node) await advance(); // 真翻完且仍在本节才切
      } else if (type === 'quiz') {
        if (CFG.quizAuto) { await solveQuiz(); if (STATE.running && CFG.autoNext && currentNodeText() === node) await advance(); }
        else { setNote('测验自动答已关 → 跳过该测验', 'busy'); if (STATE.running && currentNodeText() === node) await advance(); } // 直接跳到下一节
      }
    } catch (e) { log('progress err', e); }
    finally { STATE.busy = false; }
  }
  function start() { STATE.userStopped = false; if (STATE.running) return; STATE._courseFinished = false; STATE._courseDoneSentAt = 0; STATE._rescanSeen = {}; STATE.quizAbort = false; STATE.running = true; STATE.timer = setInterval(tick, 1000); setNote('运行中', 'ok'); setTimeout(tick, 50); }
  function stop(keepNote) { STATE.userStopped = true; STATE.running = false; STATE.examRunning = false; STATE.quizAbort = true; STATE._autoResumeUntil = 0; if (loadBatch().active) setBatchActive(false); if (STATE.timer) clearInterval(STATE.timer); STATE.timer = null; try { if (STATE._xhr) STATE._xhr.abort(); } catch (e) {} STATE._xhr = null; STATE.busy = false; if (keepNote) pushState(); else setNote('已暂停'); }

  function getState() {
    const v = findVideos()[0];
    const examPage = onExamPage(), examInfo = onExamInfoPage();
    let node = currentNodeText().slice(0, 18), type = STATE.running ? detectType() : 'unknown';
    if (examPage) { type = 'exam'; const a = examAnswered(); const rs = examRemainSec(); node = '结课考试 ' + a.a + '/' + (a.t || 50) + (rs != null ? ' · 剩' + fmtClock(rs) : ''); }
    else if (examInfo) { type = 'exam'; node = '结课考试入口'; }
    else if (onExamResultPage()) { type = 'exam'; node = '结课考试结果页'; }
    else if (isExamReviewPage()) { type = 'exam'; node = '考试复盘(只读)'; }
    return { running: STATE.running, busy: STATE.busy, note: STATE.note, noteKind: STATE.noteKind,
      type, node, exam: examPage, examInfo,
      video: v ? { cur: v.currentTime, dur: v.duration, rate: v.playbackRate, muted: v.muted } : null,
      hasKey: !!apiKey(), model: apiModel(), rate: CFG.rate, mute: CFG.mute, videoFast: !!CFG.videoFast };
  }
  function fmtClock(s) { s = Math.max(0, s | 0); const h = (s / 3600) | 0, m = ((s % 3600) / 60) | 0, ss = s % 60; return (h ? h + ':' : '') + ('' + m).padStart(2, '0') + ':' + ('' + ss).padStart(2, '0'); }
  // 引擎指令处理(本地或来自顶层 postMessage)
  function handleCmd(cmd) {
    if (cmd === 'start') start();
    else if (cmd === 'stop') stop();
    else if (cmd === 'cfgReload') { Object.assign(CFG, loadCfg()); try { BANK = JSON.parse(getStoredRaw('taoke_bank', '{}')); } catch (e) {} try { KNOWN_BANK = JSON.parse(getStoredRaw(KNOWN_K, '{}')) || {}; } catch (e) {} try { SYNCED_BANK = JSON.parse(getStoredRaw(SYNC_K, '{}')) || {}; } catch (e) {} try { HARVESTED_EXAMS = JSON.parse(getStoredRaw(HARVEST_K, '{}')) || {}; } catch (e) {} pushState(); }
  }

  /* ============================================================ *
   *  通信桥:引擎在子帧 → postMessage 给顶层;UI 在顶层
   * ============================================================ */
  let engineLocal = false; // 引擎与 UI 是否同窗(独立访问 shixizhi 时)
  function findCourseFrame() {
    const exact = q('iframe.sxz-iframe');
    if (exact && exact.contentWindow) return exact;
    const cands = qa('iframe').filter((x) => /shixizhi/.test(x.src || '') && !/edm3client/i.test(x.src || '') && x.contentWindow);
    if (!cands.length) return null;
    return cands.sort((a, b) => {
      const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
      return (rb.width * rb.height) - (ra.width * ra.height);
    })[0];
  }
  function pushState() {
    const s = getState();
    if (IS_TOP) { if (typeof renderState === 'function') renderState(s); }
    else { try { window.parent.postMessage({ __taoke: 'state', __sxz: 'state', s }, '*'); } catch (e) {} }
  }
  function sendCmd(cmd) {
    if (engineLocal) { handleCmd(cmd); return; }
    const f = findCourseFrame();
    if (f && f.contentWindow) { try { f.contentWindow.postMessage({ __taoke: 'cmd', __sxz: 'cmd', cmd }, '*'); } catch (e) {} }
    else setPanelNote('未找到课程帧(请在课程学习页打开)', 'err');
  }

  /* ============================================================ *
   *  UI 面板(运行在顶层窗口,可任意拖动)
   * ============================================================ */
  let panel, fab, lastState = null;
  const CSS = `
  #sxz-panel,#sxz-fab{--sxz-bg:#fff;--sxz-subtle:#f7f6f3;--sxz-hover:#f1f1ef;--sxz-text:#37352f;--sxz-muted:#787774;--sxz-faint:#9b9a97;
    --sxz-border:#edece9;--sxz-line:#dcdad4;--sxz-link:#2383e2;--sxz-accent:#0f7b6c;
    --sxz-ok-fg:#0f5e54;--sxz-ok-bg:rgba(15,123,108,.12);--sxz-ok-bd:rgba(15,123,108,.32);
    --sxz-err-fg:#b91c1c;--sxz-err-bg:rgba(224,62,62,.12);--sxz-err-bd:rgba(224,62,62,.32);
    --sxz-busy-fg:#b35309;--sxz-busy-bg:rgba(217,115,13,.12);--sxz-busy-bd:rgba(217,115,13,.32);
    --sxz-r-sm:6px;--sxz-r-md:8px;--sxz-r-lg:12px;--sxz-shadow:0 12px 36px -8px rgba(15,15,15,.22),0 2px 8px rgba(15,15,15,.06);
    --sxz-font:'Inter Tight','PingFang SC',-apple-system,BlinkMacSystemFont,'Segoe UI','Microsoft YaHei',sans-serif;--sxz-mono:'JetBrains Mono','SF Mono',Menlo,Consolas,monospace;}
  #sxz-panel,#sxz-panel *{box-sizing:border-box}
  .sxz-svg{display:inline-block;flex:0 0 auto;vertical-align:-2px}
  #sxz-panel{position:fixed;top:54px;right:22px;width:444px;max-height:90vh;z-index:2147483647;
    background:var(--sxz-bg);border:1px solid var(--sxz-line);border-radius:var(--sxz-r-lg);box-shadow:var(--sxz-shadow);
    font-family:var(--sxz-font);font-size:15px;line-height:1.6;color:var(--sxz-text);display:flex;flex-direction:column;overflow:hidden;-webkit-font-smoothing:antialiased}
  #sxz-head{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:15px 18px;background:var(--sxz-subtle);border-bottom:1px solid var(--sxz-border);cursor:move;user-select:none}
  #sxz-head .brand{display:flex;align-items:center;gap:12px;min-width:0}
  #sxz-head .badge{width:38px;height:38px;flex:0 0 38px;display:flex;align-items:center;justify-content:center;background:var(--sxz-ok-bg);border:1px solid var(--sxz-ok-bd);border-radius:var(--sxz-r-md);color:var(--sxz-accent)}
  #sxz-head .titles{display:flex;align-items:baseline;gap:8px;min-width:0}
  #sxz-head .titles b{font-size:18px;font-weight:600;letter-spacing:.2px}
  #sxz-head .titles i{font-style:normal;font-size:12.5px;color:var(--sxz-faint);font-family:var(--sxz-mono)}
  #sxz-head .tools{display:flex;gap:4px;flex:0 0 auto}
  #sxz-head .ic{width:32px;height:32px;display:flex;align-items:center;justify-content:center;cursor:pointer;color:var(--sxz-muted);border-radius:var(--sxz-r-sm);transition:.15s}
  #sxz-head .ic:hover{background:var(--sxz-hover);color:var(--sxz-text)}
  #sxz-body{padding:18px 20px;overflow:auto;position:relative}
  #sxz-banner{display:none;margin:0 0 16px;padding:13px 15px;border-radius:var(--sxz-r-md);background:rgba(35,131,226,.10);border:1px solid rgba(35,131,226,.32);color:var(--sxz-link);font-size:14px;font-weight:600;cursor:pointer;align-items:center;gap:9px;line-height:1.45}
  #sxz-banner.show{display:flex}#sxz-banner:hover{background:rgba(35,131,226,.16)}
  #sxz-meta{display:grid;grid-template-columns:auto 1fr;gap:11px 18px;font-size:15px;margin-bottom:17px}
  #sxz-meta .k{color:var(--sxz-faint)}
  #sxz-meta .v{color:var(--sxz-text);text-align:right;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-variant-numeric:tabular-nums}
  #sxz-meta .v b{font-weight:600}
  #sxz-meta .v.clickable{cursor:pointer;color:var(--sxz-link)}#sxz-meta .v.clickable:hover{text-decoration:underline}
  .sxz-dot{display:inline-block;width:9px;height:9px;border-radius:50%;margin-right:6px}
  #sxz-status{margin:0 0 16px;padding:13px 15px;border-radius:var(--sxz-r-md);background:var(--sxz-subtle);border:1px solid var(--sxz-border);white-space:pre-wrap;min-height:22px;font-size:14.5px;color:var(--sxz-muted)}
  .tk-st-head{display:flex;align-items:center;gap:6px;font-weight:600;line-height:1.4}
  .tk-st-head .sxz-dot{margin-right:2px}
  .tk-st-sub{margin-top:4px;font-size:13.5px;line-height:1.5;opacity:.92}
  #sxz-status.ok{background:var(--sxz-ok-bg);border-color:var(--sxz-ok-bd);color:var(--sxz-ok-fg)}
  #sxz-status.err{background:var(--sxz-err-bg);border-color:var(--sxz-err-bd);color:var(--sxz-err-fg)}
  #sxz-status.busy{background:var(--sxz-busy-bg);border-color:var(--sxz-busy-bd);color:var(--sxz-busy-fg)}
  .sxz-btns{display:flex;gap:11px}.sxz-btns.col{flex-direction:column;margin-top:11px}
  .sxz-btn{flex:1;display:flex;align-items:center;justify-content:center;gap:9px;padding:13px 15px;border-radius:var(--sxz-r-md);font-size:15.5px;font-weight:600;font-family:var(--sxz-font);cursor:pointer;transition:.15s;letter-spacing:.2px;border:1px solid transparent}
  .sxz-btn:active{transform:translateY(.5px)}.sxz-btn-primary{background:var(--sxz-text);color:#fff}.sxz-btn-primary:hover{background:#2b2926}
  .sxz-btn-ghost{background:var(--sxz-bg);color:var(--sxz-text);border-color:var(--sxz-line)}.sxz-btn-ghost:hover{background:var(--sxz-hover)}
  .sxz-spin{display:inline-block;width:14px;height:14px;border:2px solid currentColor;border-top-color:transparent;border-radius:50%;animation:sxzspin .7s linear infinite;vertical-align:-2px}
  @keyframes sxzspin{to{transform:rotate(360deg)}}
  #sxz-config{position:absolute;inset:0;z-index:6;background:var(--sxz-bg);display:none;flex-direction:column}
  #sxz-config.open{display:flex}
  #sxz-config .cfg-head{display:flex;align-items:center;justify-content:space-between;padding:15px 18px;background:var(--sxz-subtle);border-bottom:1px solid var(--sxz-border)}
  #sxz-config .cfg-head b{font-size:17px;font-weight:600}#sxz-config .cfg-head .ic{cursor:pointer;color:var(--sxz-muted)}
  #sxz-config .cfg-body{flex:1;overflow:auto;padding:18px 20px}
  .sxz-field{display:flex;flex-direction:column;gap:7px;margin-bottom:15px}
  .sxz-field label{font-size:13.5px;color:var(--sxz-muted);font-weight:600;display:flex;align-items:center;justify-content:space-between;gap:8px}
  .sxz-field input,.sxz-field select,.sxz-field textarea{padding:10px 12px;border:1px solid var(--sxz-line);border-radius:var(--sxz-r-sm);font-size:14.5px;font-family:var(--sxz-mono);background:var(--sxz-bg);color:var(--sxz-text);outline:none;width:100%}
  .sxz-field select{font-family:var(--sxz-font);cursor:pointer}.sxz-field textarea{font-size:13px;resize:vertical;min-height:54px}
  .sxz-field input:focus,.sxz-field select:focus,.sxz-field textarea:focus{border-color:var(--sxz-link);box-shadow:0 0 0 3px rgba(35,131,226,.14)}
  .sxz-mini{display:inline-flex;align-items:center;gap:5px;border:1px solid var(--sxz-line);background:var(--sxz-bg);color:var(--sxz-link);border-radius:999px;padding:4px 11px;font-size:12.5px;font-weight:600;cursor:pointer;font-family:var(--sxz-font)}
  .sxz-mini:hover{background:var(--sxz-hover)}
  #sxz-cfgmsg{font-size:13px;min-height:18px;margin-top:4px;color:var(--sxz-muted)}
  #sxz-fab{position:fixed;top:54px;right:22px;z-index:2147483647;display:none;align-items:center;gap:9px;background:var(--sxz-text);color:#fff;border-radius:999px;padding:12px 20px;font-weight:600;font-size:15px;font-family:var(--sxz-font);cursor:pointer;box-shadow:var(--sxz-shadow);transition:.15s}
  #sxz-fab:hover{transform:translateY(-1px)}
  .tk-compat-note{display:flex;align-items:center;justify-content:space-between;padding:10px 14px;margin:0 0 15px;background:var(--sxz-subtle);border:1px solid var(--sxz-border);border-radius:var(--sxz-r-md);font-size:13.5px;color:var(--sxz-muted)}
  .tk-compat-note b{color:var(--sxz-text);font-weight:600}
  .tk-compat-badge{font-size:11.5px;font-weight:600;padding:2px 8px;border-radius:999px;background:var(--sxz-ok-bg);color:var(--sxz-ok-fg);border:1px solid var(--sxz-ok-bd);font-family:var(--sxz-mono)}`;
  function injectCSS() { try { GM_addStyle(CSS); } catch (e) { const s = document.createElement('style'); s.textContent = CSS; (document.head || document.documentElement).appendChild(s); } }
  function configHTML() {
    return `<div id="sxz-config"><div class="cfg-head"><b>设置</b><div class="ic" id="sxz-cfgback" title="返回">${ic('back', 17)}</div></div><div class="cfg-body">
      <div class="tk-compat-note"><span style="display:flex;align-items:center;gap:6px;">${ic('bot', 15)}<b>接口类型</b></span><span class="tk-compat-badge">OpenAI Compatible</span></div>
      <div class="sxz-field"><label>API Base URL</label><input id="cf-base" spellcheck="false" placeholder="例如: https://api.deepseek.com"></div>
      <div class="sxz-field"><label>API Key </label><input id="cf-key" type="password" placeholder="sk-..."></div>
      <div class="sxz-field"><label>模型 <span class="sxz-mini" id="cf-models">${ic('refresh', 13)}刷新模型</span></label><select id="cf-modelsel"></select><input id="cf-model" spellcheck="false" placeholder="自定义模型名" style="display:none"></div>
      <div class="sxz-field"><label>自定义请求体参数 (JSON)</label><textarea id="cf-extrabody" spellcheck="false" placeholder='可选，如 {"reasoning":{"effort":"none"}} 或 {"thinking":{"type":"disabled"}}'></textarea></div>
      <div class="sxz-field"><label>私有题库 URL <span class="sxz-mini" id="cf-banktest">${ic('zap', 12)}测试题库</span></label><input id="cf-bankurl" spellcheck="false" placeholder="可选，如 https://你的域名/bank"></div>
      <div class="sxz-field"><label>题库 Token</label><input id="cf-banktoken" type="password" placeholder="可选，对应服务端 BANK_TOKEN"></div>
      <div class="sxz-btns"><button class="sxz-btn sxz-btn-ghost" id="cf-test">${ic('zap', 15)}测试 AI</button></div>
      <div id="sxz-cfgmsg"></div></div></div>`;
  }
  function buildPanel() {
    if (panel) return; injectCSS();
    panel = document.createElement('div'); panel.id = 'sxz-panel';
    panel.innerHTML = `
      <div id="sxz-head"><div class="brand"><div class="badge" style="background:rgba(15,123,108,.1);border:1px solid rgba(15,123,108,.25);"><img src="https://status.qiuxiaotao.com/favicon.ico" class="taoke-brand-icon" style="width:24px;height:24px;border-radius:4px;object-fit:contain;" alt="" /></div><div class="titles"><b>桃课</b><i>v${(typeof GM_info !== 'undefined' && GM_info.script && GM_info.script.version) || '1.3.3'}</i></div></div>
        <div class="tools"><div class="ic" id="sxz-minz" title="收起">${ic('min', 18)}</div></div></div>
      <div id="sxz-body">
        <div id="sxz-banner">${ic('key', 15)}<span>未配置 API Key,点此配置 API Key 与 Base URL</span></div>
        <div id="sxz-meta"></div>
        <div id="sxz-status"></div>
        <div class="sxz-btns"><button class="sxz-btn sxz-btn-primary" id="sxz-toggle">${ic('play', 16)}<span>开始</span></button></div>
        ${configHTML()}
      </div>`;
    const mountAll = () => {
      try {
        if (typeof document === 'undefined' || !document || !document.body) return;
        if (panel && !panel.isConnected) document.body.appendChild(panel);
        if (fab && !fab.isConnected) document.body.appendChild(fab);
      } catch (e) {}
    };
    fab = document.createElement('div'); fab.id = 'sxz-fab'; fab.innerHTML = '<img src="https://status.qiuxiaotao.com/favicon.ico" class="taoke-brand-icon" style="width:18px;height:18px;border-radius:3px;vertical-align:middle;margin-right:6px;" alt="" /><span>桃课</span>';
    if (document.body) mountAll();
    else document.addEventListener('DOMContentLoaded', mountAll, { once: true });
    fab.onclick = () => { fab.style.display = 'none'; panel.style.display = 'flex'; };
    bindPanel(); makeDraggable(panel, panel.querySelector('#sxz-head'));
    renderState(lastState || getState());
  }
    function bindPanel() {
    const $ = (id) => panel ? panel.querySelector(id) : null;
    const on = (id, fn) => { const el = $(id); if (el) el.onclick = fn; };

    const doAutoSave = () => {
      if ($('#cf-base')) CFG.baseURL = $('#cf-base').value.trim();
      if ($('#cf-modelsel')) CFG.model = pickModel($('#cf-modelsel'), $('#cf-model'));
      CFG.keys = CFG.keys || {};
      if ($('#cf-key')) CFG.keys[CFG.provider || 'custom'] = $('#cf-key').value.trim();
      if ($('#cf-extrabody')) CFG.customExtraBody = $('#cf-extrabody').value;
      if ($('#cf-bankurl')) CFG.bankURL = $('#cf-bankurl').value.trim();
      if ($('#cf-banktoken')) CFG.bankToken = $('#cf-banktoken').value.trim();
      Object.assign(CFG, LOCKED_CFG);
      saveCfg();
      sendCmd('cfgReload');
      const msgEl = $('#sxz-cfgmsg');
      if (msgEl) {
        clearTimeout(window.__tk_save_t);
        const extraCheck = parseExtraBody(CFG.customExtraBody);
        if (!extraCheck.ok) {
          msgEl.style.color = 'var(--sxz-err-fg)';
          msgEl.textContent = '✗ ' + extraCheck.err;
        } else {
          msgEl.style.color = 'var(--sxz-muted)';
          msgEl.textContent = '✓ 已自动保存';
          window.__tk_save_t = setTimeout(() => { if ($('#sxz-cfgmsg')) $('#sxz-cfgmsg').textContent = ''; }, 2000);
        }
      }
      renderState(lastState);
    };

    function fill() {
      const base = $('#cf-base'); if (base) { base.value = CFG.baseURL || ''; base.placeholder = '例如: https://api.deepseek.com'; }
      const key = $('#cf-key'); if (key) key.value = apiKey();
      const msel = $('#cf-modelsel'); if (msel) fillModelSelect(msel, $('#cf-model'), CFG.model || '');
      const eb = $('#cf-extrabody'); if (eb) eb.value = CFG.customExtraBody || '';
      const bu = $('#cf-bankurl'); if (bu) bu.value = CFG.bankURL || '';
      const bt = $('#cf-banktoken'); if (bt) bt.value = CFG.bankToken || '';
    }
    fill();

    const openCfg = (o) => { const c = $('#sxz-config'); if (c) c.classList.toggle('open', o); renderState(lastState); };
    on('#sxz-cfgback', () => { doAutoSave(); openCfg(false); });
    on('#sxz-banner', () => openCfg(true));
    on('#sxz-minz', () => { if (panel) panel.style.display = 'none'; if (fab) fab.style.display = 'inline-flex'; });
    on('#sxz-toggle', toggleRun);

    const meta = $('#sxz-meta');
    if (meta) {
      meta.addEventListener('click', (e) => {
        const c = e.target.closest('[data-act]');
        if (c && c.dataset.act === 'cfg') openCfg(true);
      });
    }

    ['#cf-base', '#cf-key', '#cf-model', '#cf-extrabody', '#cf-bankurl', '#cf-banktoken'].forEach((id) => {
      const el = $(id);
      if (el) {
        el.addEventListener('input', doAutoSave);
        el.addEventListener('change', doAutoSave);
      }
    });
    const msel = $('#cf-modelsel');
    if (msel) {
      msel.addEventListener('change', () => { syncCustom(msel, $('#cf-model')); doAutoSave(); });
      msel.onchange = () => syncCustom(msel, $('#cf-model'));
    }

    on('#cf-models', () => {
      const baseEl = $('#cf-base');
      const base = cleanBaseUrl((baseEl ? baseEl.value : '') || CFG.baseURL);
      const key = ($('#cf-key') ? $('#cf-key').value.trim() : '') || apiKey();
      if (!base) { if ($('#sxz-cfgmsg')) $('#sxz-cfgmsg').textContent = '先填 API Base URL 再刷新'; return; }
      if ($('#sxz-cfgmsg')) $('#sxz-cfgmsg').textContent = '获取模型…';
      const cur = pickModel($('#cf-modelsel'), $('#cf-model'), '');
      refreshModels(base, key, (ids, status) => {
        if (!ids.length) { if ($('#sxz-cfgmsg')) $('#sxz-cfgmsg').textContent = `无模型/失败(HTTP ${status};确认 Base URL 带 /v1、Key 正确、脚本猫已允许跨域)`; return; }
        fillModelSelect($('#cf-modelsel'), $('#cf-model'), cur || ids[0]);
        if ($('#sxz-cfgmsg')) $('#sxz-cfgmsg').textContent = ids.length + ' 个模型,已填进下拉,选一个';
      });
    });

    on('#cf-test', async () => {
      doAutoSave();
      const extraCheck = parseExtraBody(CFG.customExtraBody);
      if (!extraCheck.ok) return;
      const msgEl = $('#sxz-cfgmsg');
      if (msgEl) { msgEl.style.color = 'var(--sxz-muted)'; msgEl.textContent = 'AI 测试中…'; }
      try {
        const c = await callLLM([{ role: 'user', content: '只回复两个字:正常' }], { maxTokens: 256 });
        if (msgEl) { msgEl.style.color = 'var(--sxz-ok-fg)'; msgEl.textContent = '✓ AI OK: ' + c.slice(0, 20); }
      } catch (e) {
        if (msgEl) { msgEl.style.color = 'var(--sxz-err-fg)'; msgEl.textContent = '✗ ' + e.message; }
      }
    });

    on('#cf-banktest', async () => {
      doAutoSave();
      const url = $('#cf-bankurl') ? $('#cf-bankurl').value.trim() : '';
      const tok = $('#cf-banktoken') ? $('#cf-banktoken').value.trim() : '';
      if ($('#sxz-cfgmsg')) $('#sxz-cfgmsg').textContent = '私有题库测试中…';
      const r = await bankTestConn(url, tok);
      if ($('#sxz-cfgmsg')) {
        $('#sxz-cfgmsg').textContent = r.ok ? (`✓ 题库连通（共 ${r.stems} 题 / ${r.rows} 条）`) : ('✗ ' + (r.err || '连接失败'));
      }
    });
  }
  function makeDraggable(el, h) {
    let sx, sy, ox, oy, d = false;
    h.addEventListener('mousedown', (e) => { if (e.target.closest('.ic')) return; d = true; sx = e.clientX; sy = e.clientY; const r = el.getBoundingClientRect(); ox = r.left; oy = r.top; e.preventDefault(); });
    document.addEventListener('mousemove', (e) => { if (!d) return; el.style.left = ox + e.clientX - sx + 'px'; el.style.top = oy + e.clientY - sy + 'px'; el.style.right = 'auto'; });
    document.addEventListener('mouseup', () => (d = false));
  }
  const TYPE_LABEL = { video: '视频', courseware: '课件', quiz: '测验', final: '结课测试', exam: '结课考试', loading: '加载中', unknown: '—' };
  function hasExperBar() { return !!q('.exper-directory-wrapper .exper-directory-item'); }
  function isCourseDetailsPage() { return /course-details/.test(location.hash + location.pathname) && !!q('.class-content-card .button-register'); }
  function getCourseDetailsPending() {
    return qa('.class-content-card').filter((c) => {
      const pb = c.querySelector('[role="progressbar"]');
      if (!pb) return false;
      const val = +(pb.getAttribute('aria-valuenow') || 0);
      return isNaN(val) || val < 100;
    });
  }
  function parseUrlKeys(u) {
    const out = [];
    try {
      const qStr = ('' + u).split('?')[1] || '';
      const sp = new URLSearchParams(qStr.split('#')[0]);
      if (sp.get('id')) out.push('id:' + sp.get('id'));
      if (sp.get('courseId')) out.push('cid:' + sp.get('courseId'));
    } catch (e) {}
    return out;
  }
  function isExperItemDone(el, bDone) {
    const title = ((el.querySelector('.items-intro, .course-name')?.innerText || el.querySelector('.items-intro, .course-name')?.textContent) || '').trim();
    const pb = el.querySelector('[role="progressbar"]');
    const prog = pb ? +(pb.getAttribute('aria-valuenow') || 0) : NaN;
    if (!isNaN(prog) && prog >= 100) return true;
    return !!(title && bDone && bDone['t:' + title]);
  }
  function captureOpenUrlAndGo(clickTarget, errMsg) {
    let captured = null;
    const origOpen = W.open, origWinOpen = window.open;
    const trap = function (u) { if (u) captured = '' + u; return null; };
    try { W.open = trap; } catch (e) {}
    try { window.open = trap; } catch (e) {}
    try { clickReal(clickTarget); }
    finally {
      try { W.open = origOpen; } catch (e) {}
      try { window.open = origWinOpen; } catch (e) {}
    }
    if (!captured) {
      if (errMsg) setPanelNote(errMsg, 'err');
      return false;
    }
    try {
      const target = new URL(captured, location.href);
      const needReload = target.origin === location.origin && target.pathname === location.pathname && target.hash !== location.hash;
      location.href = target.href;
      if (needReload) setTimeout(() => { try { location.reload(); } catch (e) {} }, 60);
      return true;
    } catch (e) {
      location.href = captured;
      return true;
    }
  }
  async function advanceExperCourse() {
    if (STATE._switchingCourse) return false;
    STATE._switchingCourse = true;
    try {
      const b = loadBatch();
      if (!b.active) { setPanelNote('本门课程已全部完成 ✓', 'ok'); return false; }
      const curItem = q('.exper-directory-item.bordered');
      const curTitle = ((curItem?.querySelector('.items-intro')?.innerText || curItem?.querySelector('.items-intro')?.textContent) || '').trim();
      markCourseDoneInBatch([...parseUrlKeys(location.href), curTitle ? ('t:' + curTitle) : '']);
      const bDone = loadBatch().done || {};

      const scanBar = async (fromCur) => {
        for (let pageTry = 0; pageTry < 15; pageTry++) {
          const items = qa('.exper-directory-item');
          const activeIdx = items.findIndex((x) => x.classList.contains('bordered'));
          const startIdx = (fromCur && pageTry === 0 && activeIdx >= 0) ? (activeIdx + 1) : 0;
          for (let i = startIdx; i < items.length; i++) {
            const it = items[i];
            if (isExperItemDone(it, bDone)) continue;
            const nextTitle = ((it.querySelector('.items-intro')?.innerText || it.querySelector('.items-intro')?.textContent) || '').trim() || '下一实验';
            setPanelNote('本门完成 ✓ → 切换: ' + nextTitle, 'ok');
            await sleep(800);
            if (captureOpenUrlAndGo(it, '未能捕获下一门实验地址，请手动点击卡片切换')) return true;
          }
          const rightBtn = q('.exper-directory-wrapper .icon-right');
          if (!rightBtn || rightBtn.classList.contains('icon-grey')) break;
          rightBtn.click();
          await sleep(320);
        }
        return false;
      };

      if (await scanBar(true)) return true;
      // 回扫第 1 页起可能遗漏的未完成实验
      for (let lTry = 0; lTry < 15; lTry++) {
        const leftBtn = q('.exper-directory-wrapper .icon-left');
        if (!leftBtn || leftBtn.classList.contains('icon-grey')) break;
        leftBtn.click();
        await sleep(220);
      }
      if (await scanBar(false)) return true;

      STATE._autoResumeUntil = 0;
      setBatchActive(false);
      sendCmd('stop');
      setPanelNote('全部实验课程已刷完 ✓', 'ok');
      return false;
    } finally {
      STATE._switchingCourse = false;
    }
  }
  function startFromCourseDetails() {
    const pending = getCourseDetailsPending();
    const targetCard = pending[0] || q('.class-content-card');
    if (!targetCard) { setPanelNote('未找到可进入的课程卡片', 'err'); return false; }
    const btn = qa('.button-register, button, div, span, a', targetCard).find((el) => /^去学习$/.test((el.innerText || el.textContent || '').trim()));
    if (!btn) { setPanelNote('未找到卡片「去学习」按钮', 'err'); return false; }
    setBatchActive(true);
    setPanelNote('正在进入实验并开启连续自动刷课…', 'busy');
    return captureOpenUrlAndGo(btn, '未能拦截卡片跳转链接，请手动点卡片「去学习」');
  }
  const toggleRun = () => {
    if (isCourseDetailsPage() && !findCourseFrame()) { startFromCourseDetails(); return; }
    if (lastState && lastState.running) {
      STATE._autoResumeUntil = 0;
      STATE._userPausedOnPage = true;
      setBatchActive(false);
      sendCmd('stop');
    } else {
      STATE._userPausedOnPage = false;
      if (hasExperBar()) setBatchActive(true);
      sendCmd('start');
    }
  };
  function setPanelNote(t, kind) { lastState = Object.assign({}, lastState || getState(), { note: t, noteKind: kind || '' }); renderState(lastState); }
  function renderState(s) {
    if (!panel || !s) return; lastState = s;
    const onListPage = isCourseDetailsPage() && !findCourseFrame();
    const pendingList = onListPage ? getCourseDetailsPending() : [];
    const tg = panel.querySelector('#sxz-toggle');
    if (tg) {
      if (onListPage) tg.innerHTML = ic('play', 16) + `<span>${pendingList.length ? '开始连刷 (' + pendingList.length + ')' : '进入实验'}</span>`;
      else tg.innerHTML = (s.running ? ic('pause', 16) : ic('play', 16)) + `<span>${s.running ? '暂停' : '开始'}</span>`;
    }
    const dot = s.running ? '#0f7b6c' : '#9b9a97';
    const keyMark = s.hasKey ? `<span style="color:var(--sxz-accent)">${ic('key', 14)}</span>` : `<span style="color:var(--sxz-err-fg)">${ic('x', 14)}</span>`;
    const meta = panel.querySelector('#sxz-meta');
    if (meta) meta.innerHTML = [
      ['当前', onListPage ? `班级实验列表 (待学 ${pendingList.length} 门)` : (s.node || '—'), 'class="v"'],
      ['AI', `${s.model || '—'} ${keyMark}`, 'class="v clickable" data-act="cfg" title="点击配置 AI"'],
    ].map(([k, val, attr]) => `<div class="k">${k}</div><div ${attr}>${val}</div>`).join('');
    const st = panel.querySelector('#sxz-status');
    if (st) {
      st.className = onListPage ? (pendingList.length ? 'busy' : 'ok') : (s.noteKind || '');
      const tLabel = TYPE_LABEL[s.type];
      const stateTitle = onListPage ? (pendingList.length ? '班级列表就绪' : '全部实验已完成') : (s.running ? ('运行中' + (tLabel && tLabel !== '—' ? ' · ' + tLabel : '')) : '已暂停');
      const headLead = s.busy ? '<span class="sxz-spin"></span>' : `<span class="sxz-dot" style="background:${onListPage ? '#0f7b6c' : dot}"></span>`;
      const rawNote = onListPage ? (pendingList.length ? '点击下方按钮自动进入并连刷全部未完成实验课' : '所有实验课已达 100%') : (s.note || '').trim();
      const isRedundant = !rawNote || rawNote === '待机' || rawNote === '已暂停' || rawNote === '运行中';
      const safeNote = rawNote.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      st.innerHTML = `<div class="tk-st-head">${headLead}<span>${stateTitle}</span></div>` + (isRedundant ? '' : `<div class="tk-st-sub">${safeNote}</div>`);
    }
    const noKey = !s.hasKey, cfgOpen = panel.querySelector('#sxz-config').classList.contains('open');
    const banner = panel.querySelector('#sxz-banner'); if (banner) banner.classList.toggle('show', noKey && !cfgOpen);
  }

  /* ============================================================ *
   *  控制台 API
   * ============================================================ */
  W.__TAOKE = W.__SXZ = { start, stop, next: advance, solveQuiz, solveExam, onExamPage, KA, autoEvaluate, autoConfirm, evalPop: findEvalPopup, netHeartbeat, examRemainSec, examAnswered, readQuestion, detectType, currentNodeText, getCurrentNodeEl, isFolderNode, expandAllFolders, hasExperBar, isCourseDetailsPage, advanceExperCourse, loadBatch, setBatchActive, findVideos, seekToNearEnd, clickReal, findPlatformNextBtn, fillGapInput, getState, knownSet, knownGet, knownGetCandidates, repairLocalBank: repairKnownBankStems, repairRemoteBank: bankRepairRemoteStems, bankRemoteAddBatch, bankRemoteSearchAll, cleanQuestionStem, answerTextsSig, extractVerifiedExamItems, maybeHarvestExam, cfg: CFG, state: STATE };

  /* ============================================================ *
   *  启动 / 角色分发
   * ============================================================ */
  installAntiIdle();
  function hasLearnUI() { return !!(q('.tree-node-content') || q('.switch-btn') || q('.catalog-tree')) || findVideos().length > 0 || onExamPage() || onExamInfoPage(); }

  // 引擎角色:嵌入的 shixizhi 学习帧(非课件查看器),或独立打开 shixizhi 且本窗即学习页
  function startEngine() {
    window.addEventListener('message', (e) => { const d = e.data; if (d && (d.__taoke === 'cmd' || d.__sxz === 'cmd')) handleCmd(d.cmd); });
    installKeepAlive(); // 引擎帧装保活(网络心跳/Worker/WebAudio/合成事件,独立于 tick)
    installExamArm(); // 监听"开始考试/再考一次"真实点击 → 托管考试(无需先开设置)
    const tryAutoResumeChild = () => {
      if (!IS_TOP && !STATE.running && !STATE.userStopped && !STATE._autoStartedOnPage && !STATE._courseFinished && hasLearnUI() && loadBatch().active) {
        STATE._autoStartedOnPage = true;
        start();
      }
    };
    if (IS_TOP || hasLearnUI()) pushState();
    tryAutoResumeChild();
    setInterval(() => {
      tryAutoResumeChild();
      if (!STATE.running && (IS_TOP || hasLearnUI())) pushState();
    }, 1500); // 仅真实学习帧上报待机状态，防空白辅助帧覆盖面板
    // 考试相关页(examContent/examInfo/examResult)自动开跑引擎:点「开始考试/再考一次」后无需手动点运行即全自动托管(进入/确认/答题/交卷由 progress 内部 arm 门控)
    setInterval(() => { try { if (!STATE.running && !STATE.userStopped && /\/(examContent|examInfo|examResult)\b/.test(location.pathname)) start(); } catch (e) {} }, 1500);
    log('引擎已就绪 @', location.href.slice(0, 70));
  }
  // UI 角色:顶层窗口
  function startUI() {
    let lastDetailsKey = '';
    const tryMount = () => {
      if (panel) return true;
      const hasFrame = !!findCourseFrame();
      const onDetails = isCourseDetailsPage();
      if (!(hasFrame || engineLocal || (IS_SHIXIZHI && hasLearnUI()) || onDetails)) return false;
      buildPanel();
      if (typeof GM_registerMenuCommand !== 'undefined') GM_registerMenuCommand('开始/暂停桃课', toggleRun);
      if (hasFrame && hasExperBar() && loadBatch().active && !STATE._userPausedOnPage) {
        STATE._autoResumeUntil = Date.now() + 180000;
        setTimeout(() => { if (STATE._autoResumeUntil && !STATE._userPausedOnPage) { STATE._lastAutoStartSentAt = Date.now(); sendCmd('start'); } }, 900);
      }
      log('UI 面板已就绪(顶层) @', location.href.slice(0, 70));
      return true;
    };
    const ensureFrameBottomVisible = () => {
      try {
        if (engineLocal) return;
        const f = findCourseFrame();
        if (!f) return;
        const r = f.getBoundingClientRect();
        if (r && r.height > 0 && r.bottom > window.innerHeight - 12) {
          const curY = window.scrollY || document.documentElement.scrollTop || 0;
          window.scrollTo({ top: Math.max(0, curY + (r.bottom - window.innerHeight) + 24), behavior: 'instant' });
        }
      } catch (e) {}
    };
    window.addEventListener('message', (e) => {
      const d = e.data;
      if (!d) return;
      if (d.__taoke === 'state' || d.__sxz === 'state') {
        if (d.s && !d.s.running) {
          if (loadBatch().active && hasExperBar() && !STATE._userPausedOnPage) {
            if (!STATE._autoResumeUntil && !STATE._autoResumedThisPage) STATE._autoResumeUntil = Date.now() + 180000;
            if (STATE._autoResumeUntil && Date.now() < STATE._autoResumeUntil && Date.now() - (STATE._lastAutoStartSentAt || 0) >= 1200) {
              STATE._lastAutoStartSentAt = Date.now();
              sendCmd('start');
            }
          }
        } else if (d.s && d.s.running) {
          STATE._autoResumeUntil = 0;
          STATE._autoResumedThisPage = true;
          if (d.s.type === 'courseware') ensureFrameBottomVisible();
        }
        renderState(d.s);
      } else if (d.__taoke === 'scrollHost' || d.__sxz === 'scrollHost') {
        ensureFrameBottomVisible();
      } else if (d.__taoke === 'courseDone' || d.__sxz === 'courseDone') {
        if (hasExperBar()) advanceExperCourse();
        else setPanelNote('本课程所有小节已完成 ✓', 'ok');
      }
    });
    window.addEventListener('hashchange', () => {
      lastDetailsKey = '';
      if (panel) renderState(lastState || getState());
      else { tryMount(); setTimeout(tryMount, 500); setTimeout(tryMount, 1400); }
    });
    if (!tryMount()) {
      let tries = 0;
      const t = setInterval(() => { if (tryMount() || ++tries > 60) clearInterval(t); }, 700);
    }
    setInterval(() => {
      if (!panel || !isCourseDetailsPage() || findCourseFrame()) return;
      const key = qa('.class-content-card').length + ':' + getCourseDetailsPending().length + ':' + location.hash;
      if (key !== lastDetailsKey) {
        lastDetailsKey = key;
        renderState(lastState || getState());
      }
    }, 1500);
  }

    function runViewerAutoLast() {
    let guard = 0;
    const t = setInterval(() => {
      try {
        if (++guard > 40 || q('video')) { clearInterval(t); return; }
        const p = cwPageInfo(document);
        if (p && p.total > 1 && p.cur >= p.total) {
          clearInterval(t);
          clickReadDoneBtns(document);
          try { window.parent.postMessage({ __taoke: 'cwDone' }, '*'); } catch (e) {}
          return;
        }
        const last = cwLastBtn(document);
        if (last) {
          clickTargetAndParent(last);
        } else if (p && p.total > 1) {
          jumpPageByInput(document, p.total);
        }
        clickReadDoneBtns(document);
      } catch (e) {}
    }, 280);
  }
  if (IS_VIEWER) { installKeepAlive(); log('课件查看器子帧: 启动内部直跳末页引擎'); runViewerAutoLast(); return; }      // edm3 等:不建面板、不跑引擎(主帧驱动它)
  if (IS_SHIXIZHI && !IS_TOP) { startEngine(); return; }          // 嵌入的学习帧:纯引擎(startEngine 含 installKeepAlive)
  if (IS_TOP) {                                                   // 顶层:UI(+ 独立打开时本地引擎)
    if (IS_SHIXIZHI) { engineLocal = true; startEngine(); }       // 直接访问 shixizhi 顶层 → 引擎与 UI 同窗(含 installKeepAlive)
    else { bindAudioResume(); }                                   // e.huawei.com 顶层:挂 audio resume 手势(子帧解锁)
    if (!engineLocal) setInterval(() => { try { autoEvaluate(); } catch (e) {} }, 2000); // 顶层不跑 tick → 独立巡评价(评价层可能落在顶层窗口)
    startUI();
  }
})();

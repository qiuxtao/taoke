// taoke-core.mjs — 桃课核心提取与解析纯逻辑函数镜像
const q = (s, r) => { try { return (r || globalThis.document).querySelector(s); } catch (e) { return null; } };
const qa = (s, r) => { try { return [...(r || globalThis.document).querySelectorAll(s)]; } catch (e) { return []; } };
const vis = (el) => !!el;

export function findGapInputs(root) {
  return qa('input[placeholder*="答案"], input[placeholder*="请输入"], textarea[placeholder*="答案"], textarea[placeholder*="请输入"], .test-content input:not([type="radio"]):not([type="checkbox"]):not([type="hidden"]):not([type="button"]):not([type="submit"]), .test-content textarea, .contentArea input:not([type="radio"]):not([type="checkbox"]):not([type="hidden"]):not([type="button"]):not([type="submit"]), .contentArea textarea, [class*="gap"] input, [class*="gap"] textarea', root)
    .filter((el) => vis(el) && !/search|kw|filter/i.test(el.name || el.id || el.className));
}

export function parseGapAnswers(content, count = 1) {
  if (!content) return [];
  let lines = ('' + content)
    .split(/[\r\n]+|[;；]+/)
    .map((s) => s.replace(/^(空?\d+[\.、:：\s]+|第\d+空[\.、:：\s]+)/, '').trim())
    .filter(Boolean);
  if (lines.length === 0 && ('' + content).trim()) {
    lines = [('' + content).trim().replace(/^(空?\d+[\.、:：\s]+|第\d+空[\.、:：\s]+)/, '').trim()];
  }
  return lines.slice(0, count || 1);
}

export function extractOptions(root) {
  const all = qa('.option-list-item', root).filter(vis);
  const items = all.length ? all : qa('[class*="option-item"], label.option-list, .kltCourse-radio-wrapper, .kltCourse-checkbox-wrapper', root).filter(vis);
  const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  return items.map((it, idx) => {
    const ord = q('.option-order-str', it) || q('.option-order', it);
    const con = q('.option-content', it);
    let letter = ord ? (ord.innerText || ord.textContent || '').trim().replace(/[^A-Za-z]/g, '').toUpperCase() : '';
    const text = con ? (con.innerText || con.textContent || '').trim() : (it.innerText || it.textContent || '').trim();
    if (!letter) {
      const m = (it.innerText || it.textContent || '').trim().match(/^([A-Z])\b/);
      letter = m ? m[1] : '';
    }
    if (!letter) {
      if (/^正确$|^对$/.test(text)) letter = 'A';
      else if (/^错误$|^错$/.test(text)) letter = 'B';
      else if (idx < 26) letter = LETTERS[idx];
    }
    return { letter, text: text.replace(/^[A-Z][\.、．\s]+/, '').trim() };
  }).filter((o) => o.letter);
}

export function extractQuestion(root) {
  const doc = root && root.ownerDocument ? root.ownerDocument : root;
  const body = (doc && doc.body) || root;

  const typeEl = q('.type-name', root);
  let type = typeEl ? (typeEl.innerText || typeEl.textContent || '').trim() : '';
  const idxM = ((body && (body.innerText || body.textContent)) || '').match(/第\s*(\d+)\s*\/\s*(\d+)\s*题/);
  const index = idxM ? +idxM[1] : 1, total = idxM ? +idxM[2] : 1;

  const options = extractOptions(root);
  const gapInputs = findGapInputs(root);

  if (!type) {
    if (options.length) type = options.length > 2 ? '单选题' : '判断题';
    else if (gapInputs.length) type = '填空题';
    else type = '单选题';
  } else if (gapInputs.length && !options.length) {
    type = '填空题';
  }

  let stemRoot = null;
  if (typeEl) {
    let box = typeEl.parentElement, hop = 0;
    while (box && box.querySelectorAll('.option-list-item, [class*="option-item"], label.option-list, input').length === 0 && hop < 10) {
      box = box.parentElement; hop++;
    }
    stemRoot = box;
  }
  stemRoot = stemRoot || q('.test-content', root) || q('.contentArea', root) || body;
  let full = ((stemRoot && (stemRoot.innerText || stemRoot.textContent)) || '').replace(/\s+/g, ' ');
  options.forEach((o) => { if (o.text) full = full.split(o.text).join(' '); });
  full = full
    .replace(/尝试键盘方向键[，,]?\s*切换上下题吧/g, ' ')
    .replace(/返回|随堂测验|结课测试|[\(（]\s*(?:单选题|多选题|判断题|填空题)\s*[\)）]|单选题|多选题|判断题|填空题|已答[:：]?\s*\d+\s*\/\s*\d+|剩余时间[：:]\s*[\d:：]+|满分[：:]\s*\d+\s*分|及格[：:]\s*\d+\s*分|交卷|下一题|上一题|上一讲|下一讲|存疑|收藏|标记|第\s*\d+\s*\/\s*\d+\s*题|[A-Z][\.、．](?=\s)|请输入答案/g, ' ')
    .replace(/[<>＜＞]|&[lg]t;/g, ' ');
  let stem = full.replace(/\s+/g, ' ').trim()
    .replace(/^\s*(?:\d{1,3}\s*(?:[、．]|\.(?!\d))\s*|[、．,，]+\s*)+/, '')
    .replace(/\s+([。？！；：，、])/g, '$1')
    .replace(/_{2,}/g, '___')
    .replace(/([。？！.?!])\s*(?:（\s*）|\(\s*\))\s*$/, '$1')
    .trim();
  if (/___/.test(stem)) {
    stem = stem.replace(/\s*(?:（\s*）|\(\s+\))\s*$/, '').replace(/([\u4e00-\u9fa5])\s*\(\s*\)\s*$/, '$1');
  } else {
    stem = stem.replace(/\s*(?:（\s*）|\(\s+\))\s*$/, '（ ）').replace(/([\u4e00-\u9fa5])\s*\(\s*\)\s*$/, '$1（ ）');
  }
  stem = stem.trim().slice(0, 600);
  return { type, index, total, options, gapInputs, stem };
}

export function parseLetters(content, qd) {
  const valid = qd.options.map((o) => o.letter);
  let got = (('' + content).toUpperCase().match(/[A-Z]/g) || []).filter((l) => valid.includes(l));
  if (!got.length) {
    for (const o of qd.options) { if (o.text && content.includes(o.text)) got.push(o.letter); }
    if (/正确|对|是|√/i.test(content) && !got.length) { const t = qd.options.find((o) => /正确|对/.test(o.text)); if (t) got.push(t.letter); }
    if (/错误|错|否|×/i.test(content) && !got.length) { const f = qd.options.find((o) => /错误|错/.test(o.text)); if (f) got.push(f.letter); }
  }
  if (!/多选/.test(qd.type)) got = got.slice(0, 1);
  return [...new Set(got)];
}

export function detectType({ root, currentNodeText: cur = '', autoFinalTest = true } = {}) {
  if (!cur) return 'loading';
  if (/结课测试|期末|结业考试/.test(cur)) return autoFinalTest ? 'quiz' : 'final';
  if (root) {
    const currNode = root.querySelector('.tree-node-content.is-current');
    if (currNode) {
      const hi = currNode.querySelector('.header-icon use');
      const ref = hi ? (hi.getAttribute('xlink:href') || hi.getAttribute('href') || '') : '';
      if (/icon-catalog-(edm|document|courseware|file|pdf|article|doc|image|pic)/.test(ref)) return 'courseware';
      if (/icon-catalog-quiz/.test(ref)) return 'quiz';
      if (/icon-catalog-video/.test(ref)) return 'video';
    }
  }
  if (/课件|资料|文档|图文|实验|指南|手册|简介|阅读|PPT|PDF|word/i.test(cur)) return 'courseware';
  if (/随堂测验|测验/.test(cur)) return 'quiz';
  if (root && (root.querySelector('.content-document') || root.querySelector('.courseware-wrapper') || root.querySelector('iframe[src*="edm3client"]'))) return 'courseware';
  return 'video';
}

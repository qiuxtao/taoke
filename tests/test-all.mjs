// test-all.mjs — 桃课全套功能单元测试
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import {
  extractQuestion,
  extractOptions,
  findGapInputs,
  parseGapAnswers,
  parseLetters,
  detectType,
} from './taoke-core.mjs';

function createDom(html) {
  const dom = new JSDOM(html);
  // polyfill innerText
  Object.defineProperty(dom.window.HTMLElement.prototype, 'innerText', {
    configurable: true,
    get() { return this.textContent; }
  });
  return dom.window.document;
}

test('单选题：提取题型、题干、序号与选项', () => {
  const doc = createDom(`
    <div class="contentArea"><div class="test-content">
      <span class="type-name">单选题</span>
      <div>第 1/5 题</div>
      <div class="subject-title">1、TCP 协议工作在 OSI 模型的哪一层？（单选题）</div>
      <div class="option-list">
        <div class="option-list-item"><span class="option-order-str">A.</span><span class="option-content">应用层</span></div>
        <div class="option-list-item"><span class="option-order-str">B.</span><span class="option-content">传输层</span></div>
        <div class="option-list-item"><span class="option-order-str">C.</span><span class="option-content">网络层</span></div>
        <div class="option-list-item"><span class="option-order-str">D.</span><span class="option-content">物理层</span></div>
      </div>
    </div></div>
  `);
  const qd = extractQuestion(doc);
  assert.equal(qd.type, '单选题');
  assert.equal(qd.index, 1);
  assert.equal(qd.total, 5);
  assert.equal(qd.options.length, 4);
  assert.equal(qd.options[1].letter, 'B');
  assert.equal(qd.options[1].text, '传输层');
  assert.match(qd.stem, /TCP 协议工作在/);
});

test('多选题：提取多选项 A-D', () => {
  const doc = createDom(`
    <div class="test-content">
      <span class="type-name">多选题</span>
      <div>第 2/5 题</div>
      <div class="subject-title">2、以下属于私有 IP 地址范围的是？（多选题）</div>
      <div class="option-list">
        <div class="option-list-item"><span class="option-order-str">A.</span><span class="option-content">10.0.0.0/8</span></div>
        <div class="option-list-item"><span class="option-order-str">B.</span><span class="option-content">172.16.0.0/12</span></div>
        <div class="option-list-item"><span class="option-order-str">C.</span><span class="option-content">192.168.0.0/16</span></div>
        <div class="option-list-item"><span class="option-order-str">D.</span><span class="option-content">8.8.8.8</span></div>
      </div>
    </div>
  `);
  const qd = extractQuestion(doc);
  assert.equal(qd.type, '多选题');
  assert.equal(qd.options.length, 4);
  const letters = parseLetters('ABC', qd);
  assert.deepEqual(letters, ['A', 'B', 'C']);
});

test('判断题：无字母序号时自动映射 A.正确 / B.错误', () => {
  const doc = createDom(`
    <div class="test-content">
      <span class="type-name">判断题</span>
      <div>第 3/5 题</div>
      <div>3、数据链路层负责将分组从源端传输到目的端。（判断题）</div>
      <div class="option-list">
        <div class="option-list-item"><label><input type="radio"><span>正确</span></label></div>
        <div class="option-list-item"><label><input type="radio"><span>错误</span></label></div>
      </div>
    </div>
  `);
  const qd = extractQuestion(doc);
  assert.equal(qd.type, '判断题');
  assert.equal(qd.options.length, 2);
  assert.equal(qd.options[0].letter, 'A');
  assert.equal(qd.options[0].text, '正确');
  assert.equal(qd.options[1].letter, 'B');
  assert.equal(qd.options[1].text, '错误');
  assert.deepEqual(parseLetters('错误', qd), ['B']);
});

test('填空题：输入框检测与文本自动解析', () => {
  const doc = createDom(`
    <div class="test-content">
      <span class="type-name">填空题</span>
      <div>第 4/5 题</div>
      <div>4、VRP 提供基本的权限控制，其中______级用户可执行系统基本运行命令。（填空题）</div>
      <div class="gap-list">
        <input placeholder="请输入答案" class="kltCourse-input" />
      </div>
    </div>
  `);
  const qd = extractQuestion(doc);
  assert.equal(qd.type, '填空题');
  assert.equal(qd.gapInputs.length, 1);
  assert.equal(qd.options.length, 0);
  assert.ok(!qd.stem.includes('请输入答案'));

  assert.deepEqual(parseGapAnswers('监控', 1), ['监控']);
  assert.deepEqual(parseGapAnswers('1. 监控\n2. 配置', 2), ['监控', '配置']);
  assert.deepEqual(parseGapAnswers('第1空：管理；第2空：运维', 2), ['管理', '运维']);
});

test('detectType 节点类型智能判定', () => {
  assert.equal(detectType({ currentNodeText: '1.1 网络基本概念' }), 'video');
  assert.equal(detectType({ currentNodeText: '本章导读' }), 'video');
  assert.equal(detectType({ currentNodeText: '本章课件（可下载）' }), 'courseware');
  assert.equal(detectType({ currentNodeText: '课程简介与资料下载' }), 'courseware');
  assert.equal(detectType({ currentNodeText: '本章实验1：熟悉eNSP的基本操作' }), 'courseware');
  assert.equal(detectType({ currentNodeText: '实验指导书' }), 'courseware');
  assert.equal(detectType({ currentNodeText: '随堂测验' }), 'quiz');
  assert.equal(detectType({ currentNodeText: '结课测试' }), 'quiz');
});

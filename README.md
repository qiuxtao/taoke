<div align="center">

# <img src="https://status.qiuxiaotao.com/favicon.ico" width="28" height="28" style="vertical-align:middle;border-radius:6px;" alt="" /> 桃课

### 华为 shixizhi 全自动极速刷课助手

> 极简 · 纯净 · 极速。默认全功能自动开启：视频秒过 + 课件图文秒过 + 随堂测验 AI 答题 + 自动连播

[![Version](https://img.shields.io/badge/版本-v1.3.3-2563eb?style=flat-square)](#)
[![License](https://img.shields.io/badge/许可证-MIT-475569?style=flat-square)](#)
[![JavaScript](https://img.shields.io/badge/JavaScript-ES2022-F7DF1E?style=flat-square&logo=javascript&logoColor=black)](#)

</div>

---

## 项目亮点 · Highlights

相比传统庞大臃肿的刷课脚本，**桃课** 彻底精简了无关功能与多余开关，默认全自动开启，专注于纯粹的高效体验：

- **视频秒过（Video Fast Pass）**：检测到视频后直接瞬时拖至最后 0.5 秒，自动播放触发进度上报，出绿勾后自动前进。
- **课件 / 图文 / 文档秒过（Doc Fast Pass）**：
  - 智能识别文档、资料、长图、实验指导、PPT 等各类小节；
  - 瞬时直跳触底并派发原生滚动事件，自动点击「完成学习 / 我已阅读」确认按钮；
  - 待目录树打上绿对勾后（通常仅需 0.5~1 秒）立即秒切下一讲。
- **随堂测验全自动 AI 答题（AI Quiz Solver）**：
  - 完整支持 **单选题、多选题、判断题、填空题** 四大常见题型；
  - 兼容 OpenAI 规范（可自由配置 Base URL、API Key 与 Model，支持各类大模型）；
  - 同一场测验自动记忆正误，未满分自动再测纠错，直至满分通过；
  - 满分题目自动归档至本地题库，再次遇到实现秒答。
- **默认全自动运行**：无需繁琐手动勾选，开箱即用，进入课程自动开刷并自动连播。
- **极简紧凑 UI**：轻量悬浮面板，去除冗余开关，支持自由拖拽与一键折叠。

---

## 安装与使用

### 1. 安装脚本
1. 在浏览器安装 **Tampermonkey**（油猴）或 **ScriptCat**（脚本猫）；
2. **在线安装（支持自动检查更新）**：直接打开 [`taoke.user.js` 安装直链](https://raw.githubusercontent.com/qiuxtao/taoke/main/taoke.user.js) 确认安装（或复制该链接到油猴「实用工具 → 从 URL 安装」）；
3. **离线安装**：新建用户脚本，复制本仓库中的 [`taoke.user.js`](./taoke.user.js) 全部内容并保存。

### 2. 配置 AI 答题（可选）
若需要随堂测验自动答题：
1. 打开华为实习之（shixizhi）课程页面，右上方会展示桃课浮窗；
2. 点击面板中「未配置 API Key」横幅或 AI 状态项展开配置：
   - **Base URL**：填入对应平台的 API 端点地址（例如 `https://api.deepseek.com` 或中转站地址）
   - **API Key**：填入您的 API Key（`sk-...`），本地存储保证安全
   - **Model**：填入模型名（支持点击「刷新模型」直接拉取列表）
3. 修改后自动保存生效。

### 3. 开始刷课
刷新或进入课程页面后，桃课将默认全自动进行视频/课件秒刷与测验作答，如需人工打断可随时点击「暂停」。

---

## 项目结构

```
taoke/
├── taoke.user.js          # 核心用户脚本
├── package.json           # 项目配置与测试命令
├── README.md              # 项目文档
└── tests/                 # 离线自动化测试套件
    ├── taoke-core.mjs     # 纯逻辑提取镜像
    └── test-all.mjs       # 题型提取与流程测试
```

运行自动化测试：
```bash
npm install
npm test
```

---

<div align="center">
<sub>Designed for faster and cleaner learning.</sub>
</div>

# 桃课 · 私有轻量云题库服务（Docker 一键部署）

特点：零第三方 PyPI 依赖（纯 Python 标准库 + SQLite WAL），支持多账号/多电脑共享题库、Token 鉴权，并自带网页查题管理页 `/ui`。

## 大陆云服务器快速部署

1. 将本 `bank/` 目录上传到云服务器（如 `/opt/taoke-bank`）：
   ```bash
   cd /opt/taoke-bank
   cp .env.example .env
   ```

2. 修改 `.env`，务必设置一个强随机 `BANK_TOKEN`（例如用 `openssl rand -hex 24` 生成）：
   ```env
   BANK_TOKEN=你的随机密钥
   BANK_BIND=0.0.0.0:8799
   BASE_IMAGE=docker.m.daocloud.io/library/python:3.11-slim
   ```
   > 若拉取默认镜像源超时，可在 `.env` 中把 `BASE_IMAGE` 替换为服务器已配置好加速器的 `python:3.11-slim`，或其它可用国内镜像站前缀。

3. 启动容器（数据持久化在当前目录 `./data/bank.db`）：
   ```bash
   docker compose up -d --build
   ```

4. 防火墙与反向代理建议：
   - **直接端口访问**：在云服务器安全组放行 `8799/TCP`，脚本「设置 → 私有题库 URL」填写 `http://你的服务器IP:8799`、并填入相同的 `BANK_TOKEN`（脚本通过 `GM_xmlhttpRequest` 跨域请求，不受网页 HTTPS 混合内容限制）。
   - **生产更推荐（域名 + Nginx HTTPS）**：将 `BANK_BIND` 改为 `127.0.0.1:8799`，在 Nginx 中反代到 `http://127.0.0.1:8799` 并启用 HTTPS，可避免公网传输明文 Token：
     ```nginx
     location /bank/ {
         proxy_pass http://127.0.0.1:8799/;
         proxy_set_header Host $host;
         proxy_set_header X-Real-IP $remote_addr;
     }
     ```
     此时脚本中「私有题库 URL」填写 `https://你的域名/bank`。

## 查看与管理已积累的题目

浏览器直接打开：

- `http(s)://你的地址/ui`（或根路径 `/`）

输入你在 `.env` 设置的 `BANK_TOKEN` 后即可：
- 查看总题数、去重题干数及各题型数量统计；
- 按关键词与题型分页检索全部题干与标准答案；
- 删除错误条目或一键导出 `taoke-bank-backup.json` 备份。

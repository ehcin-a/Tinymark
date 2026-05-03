# Watermark Studio

一个极简的网页应用：

- 上传图片
- 调用 `remove.bg` 提取主体
- 生成透明背景的黑白轮廓 PNG
- 生成透明背景的简化 SVG 线稿
- 调整透明度与尺寸
- 下载 PNG / SVG

## 本地运行

1. 安装依赖

```bash
npm install
```

2. 复制环境变量

```bash
cp .env.example .env.local
```

3. 在 `.env.local` 中填写你的 `REMOVEBG_API_KEY`

```env
REMOVEBG_API_KEY=your_remove_bg_api_key
```

4. 启动开发环境

```bash
npm run dev
```

打开 [http://localhost:3000](http://localhost:3000) 即可使用。

## 技术说明

- 前端：Next.js App Router + React + TypeScript
- 主体提取：服务端路由封装 `remove.bg`
- 轮廓与 SVG：浏览器端 Canvas 线稿提取 + `imagetracerjs` 矢量化
- 部署：Vercel

## 部署到 Vercel

1. 导入该项目到 Vercel
2. 在项目环境变量中添加 `REMOVEBG_API_KEY`
3. 执行部署

部署完成后，服务端 API 路由会自动在 Vercel 上代理 `remove.bg` 请求，不会把 API Key 暴露到浏览器端。

## 备注

- 建议上传主体清晰、背景相对简单的图片，线稿效果更稳定。
- `remove.bg` 当前文档示例仍使用 `POST https://api.remove.bg/v1.0/removebg`，并通过 `X-Api-Key` 传递密钥。

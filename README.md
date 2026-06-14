# 企业AI诊断智能体界面原型

这是一个纯静态网页原型项目，包含 3 个页面：

- `index.html`：首页
- `diagnosis-form.html`：信息填写页
- `diagnosis-report.html`：诊断结果页

## 本地预览

直接双击 `index.html` 可以预览。

如果希望用本地服务预览，可在本目录运行：

```bash
npx serve .
```

## 部署方式

### Vercel

1. 把本文件夹上传到 GitHub 仓库。
2. 在 Vercel 中导入该仓库。
3. Framework Preset 选择 `Other`。
4. Build Command 留空。
5. Output Directory 留空或填写 `.`。
6. 部署完成后访问 Vercel 生成的公网地址。

### Netlify

1. 把本文件夹上传到 GitHub 仓库。
2. 在 Netlify 中选择 `Add new site`。
3. Build command 留空。
4. Publish directory 填写 `.`。
5. 部署完成后访问 Netlify 生成的公网地址。

### GitHub Pages

1. 把本文件夹内容提交到 GitHub 仓库。
2. 打开仓库 Settings。
3. 进入 Pages。
4. Source 选择当前分支，目录选择 root。
5. 保存后等待 GitHub 生成访问地址。

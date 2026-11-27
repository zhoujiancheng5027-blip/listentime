# 把 ListenTime 传到 GitHub

> 结论先说：**这个仓库文件夹已经做好了**，`listentime-repo/` 里的东西直接就是仓库内容，
> 根目录就是网站本体，推上去开 Pages 就能访问。

## 先检查一件事

我这台机器上 `github.com` **连不上**（curl 12 秒超时），而且没有装 git、没有 gh 命令行、
也没有任何 GitHub 凭据。所以最后这一步发布，得你在能访问 GitHub 的网络里做。

先在浏览器打开 <https://github.com>：

- **能打开** → 走下面「方案 A」，零安装，网页拖拽就行
- **打不开** → 走「方案 C」，用国内能访问的 Gitee（实测 5 秒内通）

---

## 方案 A：网页上传（不用装任何东西）

1. 登录 GitHub → 右上角 **+** → **New repository**
2. 仓库名填 `listentime`，可见性选 **Public**（Pages 免费版要公开仓库），**不要**勾初始化 README
3. 创建后进仓库，点 **uploading an existing file**（或 `Add file → Upload files`）
4. 把 `listentime-repo` **文件夹里的所有内容**（不是文件夹本身）拖进去
   - 注意：直接拖文件夹时，Chrome 会把 `.github`、`.gitignore` 这类点开头的文件**跳过**
   - 所以建议：先拖 `index.html` + `assets/` + `test/` + `tools/` + 那几个 .md，
     然后单独用 `Add file → Create new file` 手建 `.nojekyll`（内容留空即可）
5. 底部 Commit changes

## 方案 B：命令行（装了 Git 的话最干净）

```bash
cd listentime-repo
git init
git add -A
git commit -m "feat: ListenTime — Apple 健康耳机听歌时长分析"
git branch -M main
git remote add origin https://github.com/<你的用户名>/listentime.git
git push -u origin main
```

如果推不动（国内常见），改用 SSH：

```bash
git remote set-url origin git@github.com:<你的用户名>/listentime.git
```

---

## 开 GitHub Pages（让仓库变成一个能访问的网站）

推上去之后：仓库 → **Settings** → **Pages**

- **Source** 选 `Deploy from a branch`
- **Branch** 选 `main`，目录选 `/ (root)`
- Save

等一两分钟，地址是 `https://<用户名>.github.io/listentime/`。

> 仓库里还带了一个 `.github/workflows/pages.yml`，如果你更想用 Actions 部署，
> 把 Source 改成 `GitHub Actions` 即可——两种方式二选一，不要同时开。

⚠️ 国内访问 `github.io` 同样不稳定，**Pages 只当代码托管和备用站**，
真正的线上地址还是 Netlify 那个。

---

## 方案 C：GitHub 打不开，用 Gitee（国内可访问）

1. 注册 <https://gitee.com>（手机号即可）
2. 新建仓库 `listentime`，**不要**初始化
3. 网页上传同一批文件（和方案 A 一样）
4. 想开网页托管：仓库 → **服务** → **Gitee Pages** → 启动
   （需要实名认证；近年审核较严，若提示不可用，就只当代码仓库用）

命令行同理：

```bash
git remote add origin https://gitee.com/<你的用户名>/listentime.git
git push -u origin main
```

---

## 仓库里都有什么

```
listentime-repo/
├─ index.html              页面（仓库根目录 = 网站根目录）
├─ manifest.webmanifest    PWA 配置
├─ assets/                 样式、逻辑、图标、fflate
├─ test/                   83 项测试 + 测试数据生成器
├─ tools/pack.js           打包出 dist.zip
├─ README.md               项目说明（含线上地址）
├─ 部署说明.md              托管与域名怎么搞
├─ LICENSE                 MIT
├─ .gitignore              忽略 dist/ 和 dist.zip
├─ .nojekyll               让 Pages 原样发布
└─ .github/workflows/pages.yml   可选：Actions 自动部署
```

## 上传前建议

先本地确认一下东西都在：

```bash
# 在 listentime-repo 目录里
node test/test-parser.js     # 应该 67 项全过
node test/test-zip.js        # 应该 16 项全过
node tools/pack.js           # 能打出 dist.zip
```

没有 node 也没关系——这些只是给以后改代码时用的，上传本身不需要。

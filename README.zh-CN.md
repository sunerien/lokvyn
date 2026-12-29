<div align="center">
  <img src="src-tauri/icons/128x128.png" width="88" height="88" alt="" />
  <h1>Lokvyn</h1>
  <p>适用于 Mac 的 Ollama 桌面客户端。比较模型版本、管理下载，在本机对话。</p>
  <p>
    <a href="https://github.com/sunerien/lokvyn/releases/latest"><img src="https://img.shields.io/github/v/release/sunerien/lokvyn" alt="最新版本" /></a>
    <a href="https://github.com/sunerien/lokvyn/actions/workflows/ci.yml"><img src="https://github.com/sunerien/lokvyn/actions/workflows/ci.yml/badge.svg?branch=main" alt="主分支 CI" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache%202.0-blue" alt="Apache License 2.0" /></a>
  </p>
  <p><a href="README.md">English</a> · <strong>简体中文</strong></p>
  <p>
    <a href="#安装">安装</a> ·
    <a href="#第一次对话">第一次对话</a> ·
    <a href="#模型管理">模型管理</a> ·
    <a href="#本地-api">本地 API</a> ·
    <a href="#开发">开发</a>
  </p>
</div>

## 安装

**仅支持搭载 Apple 芯片的 Mac。** 安装包只包含 Lokvyn。**v0.1.0** 需要单独安装 [macOS 版 Ollama](https://ollama.com/download/mac)。从当前分支构建的应用可在 macOS 14 及以上版本自动准备引擎。

1. 打开[最新发布页](https://github.com/sunerien/lokvyn/releases/latest)，将同一版本的 `.dmg` 和对应的 `.dmg.sha256` 文件保存到「下载」文件夹，保留原文件名。
2. 在终端运行以下命令校验安装包。如果下载了其他版本，请将 `0.1.0` 换成对应的版本号。

   ```sh
   cd ~/Downloads
   shasum -a 256 -c Lokvyn_0.1.0_aarch64.dmg.sha256
   ```

3. 确认输出中的文件名与下载的版本一致，末尾显示 `OK`（例如 `Lokvyn_0.1.0_aarch64.dmg: OK`），且你信任下载来源，再继续安装。校验失败时请丢弃这两个文件。校验和只能验证文件完整性，无法证明发布者身份或应用安全性。
4. 打开 DMG，将 **Lokvyn** 拖入「应用程序」，推出磁盘映像，再从「应用程序」打开 Lokvyn。

> [!IMPORTANT]
> **首次打开时请留意 macOS 的提示。** v0.1.0 使用临时签名（Ad Hoc），没有 Apple Developer ID 签名，也未经 Apple 公证。如果系统拦截了应用，请先阅读 [Apple 的说明](https://support.apple.com/zh-cn/102445)。仅当系统提示无法验证应用或开发者，且你信任来源并愿意承担风险时，才可前往「系统设置 → 隐私与安全性」，查看是否有「仍要打开」选项。
>
> **如系统提示恶意软件、文件损坏或遭到篡改，请立即停止。** 请勿关闭 Gatekeeper 或移除文件的隔离属性。

### 首次启动当前分支构建的应用

Lokvyn 优先复用本地服务或已安装的 Ollama。两者都不可用时，会从 GitHub 下载约 190 MiB 的 [Ollama 官方运行包](https://github.com/ollama/ollama/releases/tag/v0.40.26)。请预留 1.3 GB 可用空间。Lokvyn 会校验安装包和开发者签名，再将引擎安装到当前用户目录，保留已有的系统安装。模型另行下载。

可随时取消下载，稍后从 **设置 → 启动 Ollama** 重试。关闭自动启动后，需手动启动才会准备引擎。安装成功后，可离线复用引擎。如果端口 11434 已被占用，请先检查对应的服务再重试。

### 更新 Lokvyn

v0.1.0 用户需要按上面的步骤手动安装一次首个支持应用内更新的正式版（计划为 v0.2.0）。之后在 **设置 → 软件更新** 即可检查正式版，Ollama 离线时也能使用。启动时检查默认关闭，开启后只会提醒，不会自动安装。

查看版本、大小和更新说明，选择 **立即更新** 或 **稍后提醒**。开始安装前可以取消。Lokvyn 会验证更新包签名，等正在进行的对话、API 请求和下载结束后再替换应用并重启。设置、历史对话、模型和 Ollama 引擎都会保留。

更新失败时可以回到设置重试。请从可写的“应用程序”文件夹启动 Lokvyn，并预留至少 512 MiB 空间。若重启失败，请手动打开应用，或[重新安装校验过的 DMG](#安装)。旧版应用备份的用法见[恢复说明](docs/releases.md#restore-an-installation)。未配置更新公钥的预览构建需要手动安装。

## 第一次对话

1. 首次启动默认为英文。可在 **Settings → Language** 中选择 **简体中文**。打开 **设置 → 检测连接**，连接成功后可看到本机 Ollama 的服务版本。
2. 在 **发现模型** 中点击模型名称查看详情。可以先试试 `qwen2.5:0.5b` 这样的小型文本模型。比较可用版本，选择适合本机的版本下载。已有本地文本模型时可跳过这一步。
3. 打开 **对话**，选中模型，输入「帮我给咖啡店取三个名字」，按 **Enter** 发送。回复会逐步显示。按 **Shift + Enter** 可以换行。

暂时不想下载模型，也可以打开 **API 访问 → 模型列表 → 发送请求** 测试连接。尚未安装模型时，返回空列表也属正常。

## 模型管理

| 想做什么     | 操作方法                                                                                                                                          |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| 选择模型版本 | 在 **发现模型** 中比较默认版本、下载大小和量化精度。**本机适配评估** 会估算内存和磁盘需求。上下文越长、同时运行的应用越多，实际内存占用可能越高。 |
| 管理下载     | 在 **下载** 中查看进度，暂停、继续或取消下载。                                                                                                    |
| 查看模型详情 | 在 **已安装模型** 中按名称、参数量或量化精度搜索，按运行状态筛选。选中模型可查看元数据和配置。点击一次刷新即可同时更新列表和运行状态。            |
| 释放内存     | 在 **运行中的模型** 中查看内存和显存占用。点击 **停止** 可释放模型占用的内存，保留本地文件。可手动刷新，或将自动刷新间隔设为 5、10 或 30 秒。     |

重命名或删除前，请先停止模型。**复制** 会为同一份权重添加一个名称。**重命名** 会先创建新名称，核对模型摘要，再移除旧名称。如果最后一步失败，两个名称可能同时存在，请先刷新再重试。删除模型需要确认。

## 对话与历史记录

**对话** 支持具备文本生成能力的本地模型。可以停止生成、重试中断的回复或复制原始 Markdown。标题、列表、引用、代码块和表格会随回复逐步渲染。链接和图片描述只显示文本，不会加载外部内容。发送下一条消息时，仅附带已完成的对话轮次。

点击 **新对话** 开始新的会话。在 **历史对话** 中，可按标题或模型搜索并继续对话。首条提问会成为会话标题。Ollama 离线时仍可阅读历史记录。原模型被移除或模型摘要发生变化后，原对话会变为只读。

## 本地 API

在 **API 访问** 中选择协议，将基础地址和模型名称复制到客户端。

| 协议        | 基础地址                    |
| ----------- | --------------------------- |
| Ollama      | `http://127.0.0.1:11434`    |
| OpenAI 兼容 | `http://127.0.0.1:11434/v1` |

选择支持相应能力的模型，即可测试文字对话或向量嵌入。复制的 cURL 和 Python 示例包含当前输入，分享前请检查内容。测试请求不会写入对话历史。Lokvyn 复用现有的 Ollama 服务，不会启动 API 网关或签发密钥。

## 设置与本地数据

- **界面。** 支持英文和简体中文，可选择标准或紧凑风格并设置启动页。默认使用英文、标准风格，启动后打开「已安装模型」。将运行列表刷新频率设为「手动」可关闭定时刷新，打开页面时仍会刷新一次。
- **连接。** Lokvyn 固定连接本机 `127.0.0.1:11434`。如果 Ollama 已安装但尚未运行，默认会在后台启动 `ollama serve`，无需打开 Ollama 图形界面。关闭 **自动启动 Ollama** 后，启动和重试仅检查连接，已运行的服务会继续运行。
- **服务管理。** 设置页会区分外部服务、由 Lokvyn 启动的系统安装和托管引擎。仅本次启动的进程可在应用内停止或重启。请先完成正在进行的请求和下载。退出 Lokvyn 时会停止自己启动的进程，保留外部服务。
- **引擎更新。** 在设置页查看运行来源。即使磁盘里有托管副本，也只有当前使用 Lokvyn 托管引擎时才会显示更新入口。可以手动检查，或启用打开设置页时自动检查（默认关闭）。应用会查询 GitHub 上 Ollama 的最新正式版，仅接受 0.40.x 稳定补丁。查看大小和发布说明后，需确认更新并重启。切换前可以取消。应用会等请求和下载结束，再启动新版本并检测服务，检测失败时尝试恢复旧版。模型和对话记录保留。
- **网络。** 对话和 API 测试使用本机 Ollama。**发现模型** 会将搜索词和筛选条件发送到 `ollama.com`，并从该站获取模型详情。下载模型时，Ollama 会通过网络获取模型文件。
- **存储。** 回复完成、中止或失败时，Lokvyn 将对话保存到当前 WebView 配置下的 IndexedDB，草稿仅保留在内存中。删除单条对话或清空历史都需要确认，操作无法撤销。**恢复默认设置** 经确认后只重置当前偏好，保留模型和对话历史。

## 常见问题

| 遇到的问题           | 处理方法                                                                          |
| -------------------- | --------------------------------------------------------------------------------- |
| Ollama 离线          | 在 **设置** 中点击 **启动 Ollama**，再点击 **检测连接**。检测只读取服务版本。     |
| 在对话里找不到模型   | 刷新 **已安装模型**，确认模型支持本地文本生成。仅支持向量嵌入的模型无法用于对话。 |
| 原对话变成只读       | 检查原模型及其版本。如果模型已被替换，可选用当前安装的版本新建对话。              |
| 提示历史对话保存失败 | 更改可能仅在本次会话中有效，请在关闭 Lokvyn 前复制需要保留的回复。                |

## 开发

在 macOS 上安装 Node.js 24、Rust 和 [Tauri 所需依赖](https://v2.tauri.app/start/prerequisites/)，包括 Xcode 命令行工具。在仓库根目录执行以下命令。

```sh
npm ci
npm run tauri dev
```

命令会启动 Vite 并打开 Tauri 窗口。模型相关功能需要 Ollama。其他操作系统和打包格式尚未验证。

### 检查

<details>
<summary>前端检查、Rust 检查和桌面构建</summary>

```sh
npm run format:check
npm run lint
npm run typecheck
npm test
npm run build
cargo fmt --manifest-path src-tauri/Cargo.toml --check
cargo test --manifest-path src-tauri/Cargo.toml --locked
cargo clippy --manifest-path src-tauri/Cargo.toml --locked -- -D warnings
npm run tauri build
```

[CI](.github/workflows/ci.yml) 会在提交 PR 和推送到 `main` 时运行。同一 PR 有新提交时会取消上一次运行。Ubuntu 负责工作流和 Shell 语法检查、前端与发版脚本测试以及前端构建。仅修改文档或[指定 CI 和发版工具](scripts/ci-scope.sh)的 PR 跳过 macOS 任务。其他 PR 和每次推送到 `main` 都会在 macOS 上运行 Rust 检查、构建并验证应用包，期间会缓存 Cargo 依赖和编译产物。

</details>

<details>
<summary>本机 Ollama 集成测试和模型加载检查</summary>

先确保 Ollama 正在运行。第一条命令只检查连接，第二条执行全部本机只读集成测试。

```sh
cargo test --manifest-path src-tauri/Cargo.toml --locked connects_to_local_ollama -- --ignored
cargo test --manifest-path src-tauri/Cargo.toml --locked -- --ignored
```

手动验证时，运行 `npm run tauri dev`，打开一个已安装模型的详情，加载并刷新，再停止并刷新。两次状态都应与 Ollama 的 `/api/ps` 一致。此操作会改变模型的运行状态，沿用 Ollama 的默认保活策略，服务本身会继续运行。请确认加载和停止模型不会影响其他任务后再执行。

</details>

预览构建、签名和标签发版流程见 [macOS 打包与发布](docs/releases.md)。[反馈问题](https://github.com/sunerien/lokvyn/issues/new)时，请提供 macOS 和 Ollama 版本及复现步骤，分享日志前请移除私人对话和凭据。

## 许可证

Lokvyn 采用 [Apache License 2.0](LICENSE)。已发布的 [v0.1.0 版本](https://github.com/sunerien/lokvyn/blob/v0.1.0/LICENSE) 仍适用 GPLv3。

<img src="frontend/public/noosphere-mark.png" alt="Noosphere" width="96">

# Noosphere

**简体中文** · [English](README.en.md)

在「设置 → 界面语言」切换简体中文和英文，选择保存在本机。 [1.4.0 性能记录](PERFORMANCE_1.4.md)

Noosphere 是本地优先的 AI 项目工作台。每个项目有自己的对话、任务、记忆和资料。重新打开目录后，可以沿着原来的会话和任务继续工作。

本地模型和云端 API 共用对话右下角的模型菜单。已经安装的本地引擎可以在应用里发现、启动和验证。配置好云端 API 后，也可以在当前会话中切过去。

[下载稳定版](https://github.com/2722039978-source/Noosphere/releases/latest) · [模型使用指南](MODEL_GUIDE.md) · [更新记录](CHANGELOG.md) · [发行验收](CROSS_PLATFORM_ACCEPTANCE.md) · [反馈问题](https://github.com/2722039978-source/Noosphere/issues)

## 运行预览

以下画面截取自 Windows x64 桌面版 v1.3.0，使用示例项目、附件和本地演示连接。

在「项目」中选择目录，三维档案墙会抬起对应的卡带。列表出现后就可以用方向键选择项目，按 `Enter` 进入工作区，无需等待三维场景加载。

![波浪排列的三维项目档案与最近项目列表，星图文档站已选中](screenshots/v1.3.0/project-archive.png)

**打开项目页时有卡顿？** 点右下角的画质按钮，先试「低画质」降低渲染分辨率。选「静态图」可关闭三维渲染，仍能用列表和键盘操作。自动模式下，鼠标停在卡带上且动画结束后，画布会停止重绘。[查看实测及复测方法](CROSS_PLATFORM_ACCEPTANCE.md#项目页性能复测)

<details>
<summary>查看莫比乌斯环、项目对话与模型连接检查</summary>

在底部切换「波浪」与「莫比乌斯环」，点「检视」查看所选卡带的细节。

![同一组项目切换为莫比乌斯环排列](screenshots/v1.3.0/project-loop.png)

在对话中点击回答里的引文，右侧检查器会显示附件节选和对应行号。

![Noosphere 项目对话中的附件引文与右侧检查器中的原文节选](screenshots/v1.3.0/workspace-sources.png)

在「连接检查」里向本地模型单独发起试聊，核对返回内容。

![Noosphere 模型空间的连接检查页面与本地演示模型的试聊记录](screenshots/v1.3.0/model-space.png)

</details>

## 用 Noosphere 做什么

### 在同一段对话里让多个模型分工

先在「模型」里配置两个可用连接，回到对话选好主控。在输入框下方点「协作」，或输入 `/协作` 选择命令。核对每个角色的连接、资料与权限，再按发送。只有一个模型时可以明确确认由同一连接分角色，每步仍会分别调用。

下面是 Windows x64 v1.4.0 的研究模式。示例项目用两份观测记录演示如何分工。Atlas 和 Tide 是本机演示连接，发送前可以看到每个角色将收到哪些资料。

![研究协作中主控与研究员的资料范围、两份附件和本机限制](screenshots/v1.4.0/research.png)

| 选择 | 可以这样试 | 如何核对 |
| --- | --- | --- |
| 研究 | 附上两份接口说明，输入「逐项对比参数、限额与迁移风险，有矛盾时列出两处原文。」 | 打开引文看对应版本和节选。加入核对员可以独立找反例。 |
| 写作 | 「只润色第二段。保留姐姐这个称呼，按午后、傍晚的顺序，其他段落原样保留。」再贴上原文。 | 展开版本，比较初稿和修订稿，保存手改、选段重写或导出 Markdown。 |
| 编程 | 在已授权的项目中输入「复现配置解析的空字符串边界，补回归用例，修复后运行原测试。」 | 选有工具能力的执行者，保留写入前审阅。检查具体差异和验证结果，再决定是否写回。 |

自动分工只建议只读路径。要改项目请明确选「编程」。本轮登记后会回到普通输入，任务在后台继续，原会话和「任务」都能看进度。普通对话与单模型 Agent 不需要打开协作。详见[模型和资料范围](MODEL_GUIDE.md#协作连接与资料范围)及[执行、复核与恢复](AGENT_DELIVERY.md#协作的执行与恢复)。

### 接手一个项目，找到代码入口

在「资料」为当前目录建立索引，浏览文件树、搜索定义、查看静态关系。在对话里可以问「这个项目从哪里启动？配置是在哪一步加载的？」也可以输入 `@` 选取文件或符号。点击回答中的出处，在检查器里定位对应源码行。资料工具也支持读取项目内 Windows 可执行文件的 PE 导入表和 Go 构建信息。

### 阅读资料，核对回答里的出处

把需求文档、日志、代码或有文字层的 PDF 拖进对话。比如同时添加两版需求，问「哪些验收条件变了？请按条列出，并标出出处。」Noosphere 会提取与问题相关的片段，保留文件名、页码或行号。本地模型也可以使用这些文本片段。

### 把对话变成可继续的任务

在输入框用 `/` 选择「转为任务」，也可以在「任务」页新建。比如先找出测试失败的原因，再在审批卡片上核对完整命令或文件改动，选择批准、要求修改或拒绝。任务时间线保留目标、步骤、审批和结果，完成后可以继续追问。

在已绑定目录中，选择支持工具调用的模型并授权当前工作区，Agent 可以在独立工作副本内修改和验证。希望先查看差异时，可选择审阅模式。包含删除或验证失败的交付会请求确认。

打开任务记录可以查看命令的退出码、验证结果、统一文件差异和交付文件。运行中可补充要求、暂停或继续，预算用尽时可点「增加一轮预算」。应用意外退出后，从原任务继续；遇到结果未知的命令，Agent 先核查工作副本。点击「撤销本轮全部文件改动」可以恢复本次写入，遇到后续人工修改会保留冲突文件并显示原因。

在「设置」的「Agent 工具包」中点「安装官方工具包」，任务即可用内置模板生成 PPTX、DOCX、PDF、PNG 和 HTML。交付卡列出实际完成的检查。Office 文件可编辑。Windows 显示文件自带缩略图，Linux 安装受控组件后可以渲染页面。中文 PDF 和图片需要本机可读的中文字体。旧任务仍按创建时的模式显示提案和历史记录。 [Agent v2 架构、模块和验收路线](AGENT_DELIVERY.md)

### 保存值得长期保留的项目约定

可以在对话中提出「记住这个项目的构建命令和提交前要跑的检查」。确认记忆候选后，约定会保存在当前工作区。「记忆」页可以查看来源、编辑、暂停或删除。想改写一条记忆时，可以在对话里先比较前后内容，再确认保存。

## 开始使用

1. 打开 [GitHub Releases](https://github.com/2722039978-source/Noosphere/releases/latest)，下载适用的软件包。Windows 可运行安装器，或完整解压 ZIP 后启动 `Noosphere.exe`，便携版使用系统 WebView2 Runtime。Linux 可用 `sudo apt install ./Noosphere-1.4.0-linux-x64.deb` 安装 deb（文件名以下载的版本为准），或给 AppImage 添加执行权限后启动。
2. 首次启动时，先选择或启动模型。接入云端服务时，在「模型 → API 连接」填写连接信息。配置完成后，从同一个模型菜单选择本地模型或标有「API」的模型。
3. 在「项目」选择「打开目录」。也可以直接打开检测到的目录。最近项目按打开时间排列，左侧列表可以用方向键选择、按 `Enter` 进入工作区。应用上次退出时如果留在某个项目里，下次启动会恢复该项目。
4. 直接提问，或用附件按钮添加资料。按 `Ctrl+K` 搜索对话、任务、记忆和资料。按 `Ctrl+\` 切换检查器，按 `Ctrl+Shift+O` 返回所有项目。

桌面发行面向 Windows x64 和 Linux x64。Linux 包在 Ubuntu 22.04 桌面环境验收。AppImage 普通启动需要 FUSE 和系统图形运行库，缺少 FUSE 时可用 `./Noosphere-1.4.0-linux-x64.AppImage --appimage-extract-and-run`。 [发行与验收状态](CROSS_PLATFORM_ACCEPTANCE.md)

### 开放式本地模型库

在「模型」选择「导入 GGUF」或「扫描目录」。选中模型后可授权已有 llama-server，或在应用中安装适合当前平台的运行时。可在高级设置中关联视觉投影器并选择设备，然后启动、切换或停止服务。普通对话支持向已确认视觉能力的模型发送 JPEG、PNG 图像。以上功能随本分支开发，稳定版下载对应上方的已发布版本。 [模型、运行时与兼容说明](MODEL_GUIDE.md)

## 更多工具

| 入口 | 用途 |
| --- | --- |
| 模型 | 在「本地模型」导入模型或启动引擎，在「API 连接」管理配置，在「运行状态」查看系统资源与运行时。 |
| 模型 · 检查与测评 | 在「连接检查」试聊本地模型。在「实验与数据集」准备并运行测评，在「评测报告」查看逐题结果或导出报告。 |
| 模型 · 发布 | 查看发布记录、评测证据和模拟演练。 |
| 项目 | 从最近项目列表或三维档案墙进入已有目录。待审批任务会在对应卡带上显示朱砂红光导条。 |

## 模型与数据

本地模型可使用已安装的 Ollama、LM Studio 或受支持的便携 llama.cpp 环境。安装包提供桌面程序和内置服务，模型权重通过对应引擎获取。云端对话可接入 DeepSeek、OpenAI、Claude、Gemini 和 OpenAI 兼容服务。使用云端模型时，对话和提供给模型的上下文会发送至所选 API。

模型选择依次使用会话绑定、工作区默认和全局默认。显式选择不可用时会报告原因，执行中的任务保留启动时的模型。DeepSeek、OpenAI、OpenAI 兼容服务和 Ollama 提供结构化工具适配，每个模型的对话和工具能力分别验证。应用只管理自己启动并拥有的模型进程。

每条消息最多添加 3 份附件，每份不超过 200 MiB。每个会话的原件与索引合计上限为 640 MiB，应用总上限为 2 GiB。文本和代码支持 UTF-8、带 BOM 的 UTF-16 与 GB18030。PDF 提取最多 100 页的文字层和 1 MiB 文本，图片与扫描 PDF 可先在本机识别。模型收到与问题相关的文字节选，引用记有文件名、页码或行号以及来源哈希。移除草稿或删除对应会话会清理附件。

CodeLens 的静态关系依赖解析和索引覆盖范围，文件变化后请更新索引。REA 当前可读取项目内文件的 PE 导入表和 Go 构建信息，文件上限 64 MiB。工作区授权与具体目录绑定。Windows 的工作区命令使用 AppContainer，Linux 使用 bubblewrap；当前系统无法提供隔离器时，任务记录会显示命令未执行的原因。文件撤销的范围是本轮写入工作区的改动。

本地测评使用受支持的 Ollama、llama.cpp 或 Windows 上可选的 OpenVINO。报告记录模型、任务集、参数和实际观测，结果适用于该次测试条件。系统性能指标按平台支持范围显示，缺失的指标保留为未知。 [OpenVINO 接入](scripts/openvino/USAGE.txt) · [原有测评细目](https://github.com/2722039978-source/Noosphere/blob/v1.0.0-rc.2/LIMITATIONS.md#本地模型测评)

## 更新备份与恢复

「设置 → 应用信息」显示当前应用数据目录。「设置 → 会话备份」可导出会话和已有文字节选。附件原件、工作区和任务库使用应用数据备份。升级前先导出会话 JSON，再退出应用并保留原数据目录和 WebView 用户资料。跨系统迁移时导入会话，重新绑定项目和模型，配置系统凭证并重建索引。旧审批只可回看。

「设置 → 软件更新」按安装方式、系统及架构选择更新包，校验大小和 SHA-256，并导出会话 JSON。退出应用后按提示安装或替换程序。旧版便携目录如有 `config.yaml`，先核对应用数据目录再迁移。

应用退出后，可用交付包资源目录的 `bin/noosphere-backend`（Windows 为 `bin/noosphere-backend.exe`）生成快照或从快照恢复。用「应用信息」显示的实际数据目录填写绝对路径。

```text
noosphere-backend -config "<原应用数据目录>/config.yaml" -backup-data
noosphere-backend -restore-data-from "<快照目录>" -restore-data-to "<尚不存在的新目录>"
```

v1.0.1 快照同时包含本地模型注册表，权重、投影器和推理运行时需要单独保留。快照保存配置、SQLite 及其伴随文件、附件原件和任务库。恢复先核对清单与 SHA-256，再写入新目录。可用 `NOOSPHERE_DATA_DIR` 指定恢复目录并核对数据。需要回到 v0.9.0 时使用升级前快照与对应的 WebView 资料或会话 JSON。API 凭证由 Windows Credential Manager 或 Linux Secret Service 管理。需要跨机重新授权时，可从保留的模型连接记录继续配置。

## 开发和构建

各目标使用对应架构的宿主、Git、锁定的 Node.js、Rust 和 Go 工具链，以及系统 WebView 构建依赖。Windows 入口使用 PowerShell 7 和 Visual Studio「使用 C++ 的桌面开发」工作负载。 [项目版本](scripts/build-config/VERSION) · [Node.js](scripts/build-config/.node-version) · [CPython](scripts/build-config/.python-version) · [Rust](desktop/rust-toolchain.toml) · [Go](backend/go.mod) · [目标清单](scripts/platform-targets.json)

```powershell
pwsh -NoProfile -File scripts/setup.ps1 -InstallBrowser
pwsh -NoProfile -File scripts/dev.ps1
pwsh -NoProfile -File scripts/test.ps1 -Browser -Rust
```

```powershell
pwsh -NoProfile -File scripts/build.ps1
pwsh -NoProfile -File scripts/package.ps1
```

新的本地 Windows 构建将程序和运行组件归入 `release/app/`，从仓库或 `release/` 内的 `Start-Noosphere.cmd` 启动。`package.ps1` 将 NSIS 安装器、便携 ZIP、构建信息和 SHA-256 校验文件生成到 `artifacts/<版本>/`。

Linux 使用原生 Ubuntu 22.04 x64 构建环境，安装 GTK 3、WebKitGTK 4.1 开发包和系统打包工具。 [构建依赖与验收记录](CROSS_PLATFORM_ACCEPTANCE.md)

```sh
node scripts/desktop.mjs setup linux-x64
node scripts/desktop.mjs doctor linux-x64
node scripts/desktop.mjs dev linux-x64
node scripts/desktop.mjs test linux-x64
node scripts/desktop.mjs package linux-x64
```

完整桌面包包含解析和产物分析所用的私有 Python、Node 及依赖。项目测试使用用户确认的项目工具链。本地推理仍需安装对应引擎和模型权重。

| 目录 | 职责 |
| --- | --- |
| [frontend/src](frontend/src) | React / TypeScript 工作台界面，包含对话、任务、模型和项目页面。 |
| [desktop/src-tauri](desktop/src-tauri) | Tauri / Rust 桌面窗口、文件选择、服务进程管理和应用更新。 |
| [backend](backend) | Go 后端，负责模型调用、工作区、附件、任务和测评。 |
| [backend/python/codelens](backend/python/codelens) | Python CodeLens 源码解析和索引。 |

[桌面 CI](https://github.com/2722039978-source/Noosphere/actions) · [MIT License](LICENSES/MIT.txt)

## 第三方资源

Noosphere 项目档案墙沿用 RhineLabUI 的阵列、档案盒模型、材质和相机基础。RhineLabUI 的视觉参考来自《明日方舟》「莱茵生命：访问」终端。相关名称、标志、设定和设计的权利归各自权利人所有。 [RhineLabUI 上游](https://github.com/LBEILC/RhineLabUI) · [MIT 声明](frontend/public/assets/RhineLabUI-LICENSE.txt)

- REA 及依赖的许可证随内置分析组件分发。 [REA 上游](https://github.com/morluto/rea)
- 附件的 PDF 提取与文本解码。 [附件依赖许可](frontend/public/assets/Attachment-Dependencies-LICENSE.txt)
- MiSans 字体。 [版权说明](frontend/public/fonts/NOTICE.txt) · [字体许可](frontend/public/fonts/MiSans-license.pdf)
- 模型厂商图标。 [来源及商标](frontend/public/model-brands/NOTICE.txt) · [图标许可](frontend/public/model-brands/LICENSE.txt)

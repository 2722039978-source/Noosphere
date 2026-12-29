# 更新记录 · Release notes

每个版本均附英文说明。English notes follow the Chinese entry for each version.

## v1.4.0 · 多模型协作与长会话体验

- 「设置 → 界面语言」可选简体中文或 English，切换后立即生效并保存在本机。项目名、已有消息和模型回复保留原文。GitHub 文档提供中英文入口。
- 在对话输入区打开「协作」，为编程、研究或写作选择角色和模型，按角色确认可接收的资料。常用组合可保存在当前工作区。关闭协作后沿用原来的对话和单模型任务。
- 编程任务支持在草稿中执行和审阅改动。研究任务可追踪资料出处和不同结论。写作任务可比较版本、改写选段、采纳或撤回。任务记录保留分工、用量、暂停和恢复状态。
- 任务历史支持加载更早记录，跨页保留待审批提示。多个视图共用同一任务的读取结果，恢复窗口时从上次事件位置接着读取。
- 首段回复直接显示，后续片段继续合并。长代码块减少屏幕外排版，选择文字或向上翻阅时暂停跟随。命令面板搜索时保留输入法选字状态，关闭后回到原输入位置。
- 修复检查器和命令面板叠放时，快速按 Esc 可能误关底层面板或漏掉下一次按键的问题。
- 缩短工作台启动过渡，减少后台健康检查。自动画质在软件绘制明显过慢时更早降低三维档案的渲染开销，仍可手动选择高画质。
- Linux 收到系统终止信号时先走正常关窗流程，让工作台有机会保存会话并关闭后台服务。

**English · Multi-model collaboration, language selection and long chats**

- Open Settings → Interface language to switch between Simplified Chinese and English. The preference stays on your device. Project names, existing messages and model replies retain their original text.
- Select Collaborate to assign models to coding, research or writing roles. Review the material shared with each recipient and save presets per workspace. Regular chat and single-model Agent tasks still work independently.
- Review draft edits and test evidence, trace conflicting sources or compare and revise writing. Task history keeps roles, usage, pause and recovery details.
- Load older tasks without losing pending approvals. Open views share task reads. Restoring a minimized window resumes updates from the last event cursor.
- The first response appears immediately. Later fragments stay batched. Long code blocks defer offscreen layout. Selecting text or scrolling up pauses automatic following. The command palette respects IME composition and restores focus.
- Fixed rapid Escape presses closing the wrong panel or being lost when the command palette sits above the inspector.
- Startup transitions are shorter. Background health checks pause while minimized. Auto quality adapts earlier on slow software renderers. Manual high quality remains available.
- On Linux, a termination signal now requests a normal window close so the app can save the chat and shut down its services.

## v1.3.0 · 项目档案与启动性能

- 项目档案支持波浪和莫比乌斯环两种排列，可检视、缩放，也可直接用键盘打开项目。右下角可切换自动、高画质、低画质和静态图。
- 启动时优先显示项目列表，后端就绪后立即检查连接。鼠标停在档案上时，动画结束后停止重绘。低画质限制超大屏幕的渲染像素数。
- 自动模式缩小阴影和折射缓冲区，小窗口按显示尺寸生成表盘纹理。使用软件渲染时，玻璃保留透明度和反光，跳过开销较大的折射计算。
- 修复低帧率下卡带移动、缩放和切换排列耗时过长的问题。动画按实际经过的时间推进，静止后再次操作仍从原位置平滑起步。
- 首页按项目读取记忆条数和待审批摘要，减少读取完整提案、记忆内容和来源文件的开销。修复审阅模式下部分待审批任务未在首页和侧栏标出的问题。
- 流式对话只更新正在生成的消息。启动时跳过未变化的会话写入，修复存储失败时可能只保存部分变更、项目重新绑定后仍发送旧上下文的问题。
- 记忆检索按需创建全局向量索引，修复后写入的向量可能无法被检索的问题。没有变更时跳过向量快照写入，按项目读取时跳过无关记录。
- 改善模型库加载速度，修复旧连接标识中含斜杠、问号或井号时测试和删除可能定位错误的问题。

**English · Project archive and startup**

- Wave and Möbius layouts support inspection, zoom and keyboard entry. Quality settings include Auto, High, Low and Static.
- The project list appears first. A stationary pointer lets the scene rest. Smaller shadow and refraction buffers, adaptive dial textures and lower software rendering costs reduce startup work.
- Motion follows elapsed time without jumping after idle periods. Project badges and memory counts use summaries. Chat updates stay scoped to the active answer. Unchanged history and vector snapshots avoid redundant writes.
- Improved memory retrieval, storage failure handling and model loading. Fixed testing and deletion of connection IDs containing slashes, question marks or hash signs.

## v1.2.0 · 工作台体验与稳定性

- 工作台统一使用暗色界面。项目档案的静态图提升至 2880×1800，启动时先显示项目列表，三维场景可在后台准备。
- 减少三维档案中重复卡带的几何开销，检视时保留完整模型细节。高、低画质在同一个画布里切换。
- 快捷命令面板（Ctrl/⌘ + K）可搜索命令和项目内容。聊天支持选择和拖放附件、复制代码块，以及撤销会话删除。
- 修复长推理输出受总时长限制、桌面桥接同步阻塞、业务错误信息丢失，以及模型连接、索引、记忆时区、测评、发布证据和工作区刷新中的数据问题。
- 模型连接、评测和发布使用统一导航。资料检查器可查看索引、源码行和附件出处。

**English · Workbench and stability**

- Unified the dark workspace, upgraded static archive artwork to 2880 × 1800 and reduced repeated geometry while preserving inspection detail. Quality changes reuse the canvas.
- Added command search, attachment selection and drop, code copying and undo for deleted chats. Unified model navigation and source inspection.
- Fixed long reasoning timeouts, blocking desktop calls and missing errors. Corrected data handling in connections, indexing, memory time zones, evaluations, releases and workspace refresh.

## v1.1.1 · Agent 输出、视觉与会话

- 普通对话和 Agent 工具轮次的默认输出预算提高到 8,192 tokens，并使用连接中设置的输出预算。Agent 支持最多 128 KiB 的工具参数、64 KiB 的单条答复和 2 MiB 的工具响应体。
- DeepSeek Flash、Claude 和 Gemini 的视觉适配器支持图片附件。兼具视觉和 Agent 工具能力的连接可在任务中接收多张原图，并让 Agent 检查交付物的渲染预览。只附文件也可直接发送。
- 普通对话可显式启用 DeepSeek 高清 OCR。Agent 的 `deepseek_ocr` 工具按文件申请批准，使用系统凭证库中保存的官方连接识别图片和扫描文档。
- DeepSeek 连接的推理开关可启用、关闭或使用服务默认值。普通对话可展开查看推理，Agent 暂停恢复后继续传递同一轮的推理状态。
- Agent 在 48 KiB 预算内保留完整的近期对话，较长的原始任务可通过 `read_instructions` 分页读取。会话侧栏支持内联重命名并立即保存。

**English · Agent output, vision and chat**

- Default output rose to 8,192 tokens. Agent supports 128 KiB tool arguments, 64 KiB replies and 2 MiB tool response bodies.
- Added DeepSeek Flash, Claude and Gemini image input, attachment-only messages and Agent preview inspection. DeepSeek HD OCR is opt-in. Agent requests approval for each file.
- Added reasoning controls, expandable reasoning, restoration within the same turn and paged instructions. Agent retains complete recent turns within 48 KiB. Chats support inline renaming.

## v1.1.0 · Agent v2 授权自治交付引擎

- **授权自治工作流**：绑定本机项目并授权后，Agent 在私有工作副本中连续执行阅读、编辑、命令构建与验证，支持自动模式直出或审阅模式逐轮确认，交付后支持按整轮快照一键撤销并保留用户后续冲突改动。
- **持久化检查点与中途纠偏**：SQLite 持久化会话事件、工具结果与检查点，支持任务暂停/续跑、中途追加要求、追加预算与自动上下文压缩；新增 `read_file` 行号分页与会话已观察版本自动/短哈希校验。
- **跨平台隔离命令与依赖复用**：Windows 使用 LPAC 与 Job Object（配版本化只读共享工具链缓存与原生 Win32 只读依赖挂载），Linux 使用 bubblewrap 与 `ownedprocess`（逐级防符号链接校验），支持构建、测试、Git 与常用开发脚本。
- **富格式产物与真实预览**：内置离线文档工具包支持多套主题、多栏卡片、KPI 指标卡、原生可编辑表格、工作区配图嵌入与演讲者备注，生成可编辑 PPTX/DOCX 及 PDF/PNG/HTML，并为 Office 产物自动内嵌高清预览缩略图；交付卡提供校验、预览、导出与整轮差异。 [架构与验收说明](AGENT_DELIVERY.md)

**English · Agent v2**

- Authorized workspaces support private copies, continuous editing and testing, automatic delivery or review, and conflict-aware undo.
- SQLite checkpoints preserve events, tool results and instructions. Pause, resume, extend budgets and page through files with version checks.
- Windows LPAC and Job Objects and Linux bubblewrap provide isolated commands and reusable read-only dependencies.
- Generate and verify editable PPTX and DOCX documents, PDF, PNG and HTML with Office thumbnails, previews and export. [Agent guide](AGENT_DELIVERY.en.md)

## v1.0.2 · 工作台界面更新

- 调整桌面标题栏、模块导航和项目侧栏，让当前项目和模块更容易辨认。
- 更新对话列表、消息和输入区，显示上下文准备、等待回复和流式输出状态，支持从历史位置回到最新消息。
- 统一功能介绍、模型页面和各工作区的视觉样式，优化页面切换与减少动态效果时的过渡。

**English · Desktop interface**

- Updated the title bar, navigation and sidebar. Chat now shows context preparation, waiting and streaming states with a shortcut to the latest message. Aligned page transitions and reduced-motion behavior.

## v1.0.1 · 开放模型库

- 本地模型中心支持独立导入 GGUF、目录扫描、搜索、重命名、重新定位、移除登记和关联视觉投影器。运行时可复用，执行授权独立于权重登记。感谢 casen1955 提出的文件选择、权重切换及多模态需求。 [PR #16](https://github.com/2722039978-source/Noosphere/pull/16)
- 模型选择器和试聊使用受管模型的实际加载状态。网关支持逐连接的采样、工具和协议设置，具备相应能力的模型可在普通对话接收 JPEG、PNG。 [模型使用指南](MODEL_GUIDE.md)
- 桌面交付测试区分 WebView2 启动和页面就绪，并覆盖四个目标架构的模型库路径。新测试包括导入、运行时授权、模型切换和图像能力限制。 [跨平台验收说明](CROSS_PLATFORM_ACCEPTANCE.md)

**English · Open model library**

- Import, scan, search, rename, relocate and unregister GGUF models or link projectors. Runtime authorization is independent of weights. Thanks to casen1955 for [PR #16](https://github.com/2722039978-source/Noosphere/pull/16).
- The picker and test chat reflect loaded models. Connection settings cover sampling, tools, protocols and image capabilities. Native validation separates WebView readiness from page readiness and covers all four targets.

## v1.0.0

- 项目工作台整合模型连接、资料引用、项目记忆与任务操作。会话保存显式模型选择，已入队任务固定当时的模型配置。
- 任务审批核对项目、操作和目标文件版本。项目验证记录真实退出状态，备份和恢复保留可追溯的数据及附件。
- Linux AppImage 在仅有 Wayland 的会话启动时选择 Wayland。验收覆盖 Linux X11、Wayland、deb 升级和 Secret Service 凭证读回。
- 正式发行包括 Windows x64 安装器和完整便携 ZIP，以及 Linux x64 AppImage 和 deb。 [稳定版下载](https://github.com/2722039978-source/Noosphere/releases/latest) · [发行验收](CROSS_PLATFORM_ACCEPTANCE.md#10-实施与验收)

**English · Stable desktop release**

- Combined connections, citations, memory and tasks. Chats retain explicit models and queued tasks keep their original settings. Approvals check project, operation and file versions. Tests record real exit status. Backups preserve attachments and traceable records.
- Linux checks cover X11, Wayland, deb upgrades and credential recovery. Stable downloads include Windows x64 installer and ZIP, Linux x64 AppImage and deb.

## v1.0.0-rc.2 · 候选

- Linux x64 在 CI 中使用公开 v0.9.0 deb 实际安装升级。检查已安装的二进制、旧版创建的工作区是否保留，以及升级后是否能启动。
- Linux x64 在独立的 Secret Service 会话中检查加密凭证保存和重启读回。
- macOS 关闭主窗口时由原生程序隐藏窗口，保留 Dock 恢复入口。
- macOS 创建 DMG 遇到 `Resource busy` 时有限重试。
- macOS 正式公证在上传后记录提交 ID。收到 Apple 的接受结果后继续 stapling 和成品检查。
- 四目标候选包已公开。 [候选下载](https://github.com/2722039978-source/Noosphere/releases/tag/v1.0.0-rc.2)

**English · Release candidate 2**

- Tested Linux upgrades from the public v0.9.0 deb, workspace retention and Secret Service persistence. Closing a macOS window keeps Dock recovery available. DMG creation retries busy resources. Notarization retains its submission ID and continues verification after acceptance. Preview packages covered all four targets.

## v1.0.0-rc.1 · 候选

- 模型选择使用后端确认的会话绑定。已入队的任务保留当时的模型配置。补充 Provider 地址、可选参数、重定向及凭证错误处理。
- 任务审批核对任务状态、工作区绑定和目标文件身份。关联测试显示前置文件操作，记录实际退出状态。恢复数据中的审批保留为历史记录。
- 文本附件检索核对原件哈希。对话框显示远程模型发送的上下文范围。导入会话时保留来源节选，重新绑定本地资源。
- 升级前保存可校验的数据快照。加入离线备份及隔离恢复入口。Windows 更新匹配安装器或便携 ZIP，候选标签可进入四目标预览构建。
- 公开发行提供 Windows x64、Linux x64、macOS arm64 和 macOS x64 预览包。 [候选下载](https://github.com/2722039978-source/Noosphere/releases/tag/v1.0.0-rc.1) · [跨平台验收](CROSS_PLATFORM_ACCEPTANCE.md#10-实施与验收)

**English · Release candidate 1**

- Added confirmed chat bindings, scoped approvals, provider error handling, file identity checks and read-only restored approvals.
- Verified attachment hashes, showed remote sharing scope and preserved imported excerpts. Added verified snapshots, isolated recovery, installation-aware Windows updates and previews for Windows, Linux and both Mac architectures.

## v0.9.0

- 增加 Windows x64、Linux x64、macOS arm64 和 macOS x64 的独立构建入口和目标校验。
- 接入系统凭证库、私有运行时、原生目录选择及更新包按目标匹配。
- 项目测试采用受审批的固定命令。改进后端和分析进程的回收、写入冲突检查与恢复。
- 原生支持和签名进度见 [跨平台验收记录](CROSS_PLATFORM_ACCEPTANCE.md)。
- 公开发行包含 Windows x64 安装器与便携 ZIP、Linux x64 和 macOS arm64 预览包。Intel Mac 目标在标签 CI 中通过，未列入公开下载。 [发行资产](https://github.com/2722039978-source/Noosphere/releases/tag/v0.9.0)

**English · Native delivery**

- Added dedicated builds for four architectures, system credentials, private runtimes, native pickers and target-specific updates. Improved approved test execution, conflict checks, recovery and child process cleanup.
- Public downloads included Windows x64 installer and ZIP, Linux x64 and Apple Silicon previews. Intel Mac passed tag CI without a public package.

## v0.8.1 · 2026-11-17

- **单份附件支持 200 MB** · 文本、日志、代码和有文字层的 PDF 分段传输。对话按问题选取节选，并保留原文的行号或页码。
- **编辑模型会保留协议设置** · 更新同一模型连接的显示名等配置时，保留输出 Token 字段、温度支持和工具传输方式。
- **Responses 工具调用可以继续多轮** · Agent 回传工具结果时会携带服务端要求的原始输出和推理上下文。

Windows x64 提供安装器、便携 ZIP 和 SHA-256 校验文件。

**English · Attachment and protocol updates**

- Transfer text, logs, code and searchable PDFs in chunks up to 200 MB per file, with line or page references. Editing connections preserves protocol options. Responses tool turns retain required output and reasoning context.
- Windows x64 installer, ZIP and SHA-256 checksums.

## v0.8.0 · 2026-11-15

- **新图标与界面** · Windows 程序、安装包和应用内使用新的 Noosphere 图标。左侧栏随当前模块切换，回到对话可继续原有会话与任务。
- **本地模型和云端 API 同一入口** · 在对话右下角选择已配置的 API 或已发现的本地模型。同一连接显示一次，尚未启动的本地模型也可选。
- **在应用内启动和切换模型** · 扫描已安装的运行环境，按需启动和验证模型。切换受 Noosphere 管理的便携模型时，确认后会停止原有服务并启动新模型。高级选项提供重启和日志。
- **可以把文件直接带进对话** · 选择或拖入文本、代码、有文字层的 PDF，查看读取进度并重试。模型使用相关节选，引用可回到对应页码或行号。
- **任务和记忆围绕对话** · 在侧栏查看或新建任务，从历史任务继续对话。对话可生成记忆候选，也可提出改写并比较前后内容，再确认保存。
- **独立模型试聊** · 从「测评」打开短对话，检查接入情况，再按需运行正式测评。

Windows x64 提供安装器、便携 ZIP 和 SHA-256 校验文件。

**English · New desktop workspace**

- New app identity and contextual sidebar. Choose local or cloud models in chat and manage local startup, switching, logs and restarts.
- Attach files by picker or drag and drop with progress, retry and citations. Reopen tasks and review memory changes in chat. Test a connection independently before evaluation.
- Windows x64 installer, ZIP and SHA-256 checksums.

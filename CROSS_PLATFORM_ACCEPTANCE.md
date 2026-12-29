# 桌面发行验收

**简体中文** · [English](CROSS_PLATFORM_ACCEPTANCE.en.md)

## v1.4.0 多模型协作与交互性能

[场景、实测与复跑方法](PERFORMANCE_1.4.md) · [协作权限和历史恢复](AGENT_DELIVERY.md) · [构建与验证](https://github.com/2722039978-source/Noosphere/actions/workflows/ci.yml)

日常在 main 执行 `git push`。发版在干净的 main 执行 `node scripts/desktop.mjs release`。命令读取 VERSION，一次推送提交与对应标签。已有标签不会移动。直接推送版本标签也可发版。两种方式均由远端核验后发布，命令返回只表示推送已结束。

| 检查 | 之前 | 现在 |
| --- | --- | --- |
| Chromium | Windows 等待浏览器 | 同时开始，发布和汇总都要求通过 |
| Windows 安装、升级与便携版 | main 和标签各做一次，测试再次编译前端 | 保留两套验收，测试核对同一作业的前端散列 |
| Linux 与两种 macOS | 测试和打包分别准备运行时 | 同一作业核对已测资源再打包，签名仍须手动选择 |
| 发布 | 再构建、汇总上传、重新下载 | 同一提交逐项复用，校验原包，草稿完整后公开 |

按提交和平台串行领取任务，先到的一方负责构建。只信任本仓库同一工作流、同一提交的 main 或对应标签推送，核对真实作业和上传步骤。锁文件、升级基线、工具链配置和测试代码都随 Git 树固定。制品缺失或过期只补对应平台。失败时在原运行中重跑失败作业。内容不一致的已有附件会阻止发布。完整命中时的 2～5 分钟是目标，实际时间见 Actions 摘要。

本地测试记录保存在 `test/cache/checks/`，不会上传。提交前后实际输入相同可复用。强制重测使用 `scripts/test.ps1 -Fresh` 或设置 `NOOSPHERE_FRESH=1`。联网运行时和显式包路径测试始终执行。setup 在没有自定义钩子时安装只提示源码匹配的 pre-push，不执行测试。远端不接受普通本地记录为发布依据。

Windows x64 安装器和 Linux x64 deb 的原位升级测试以 v1.3.0 为起点，下载后先校验上一版发行文件的 SHA-256。main 构建四个目标，版本标签构建并公开分发 Windows x64 与 Linux x64。macOS 两种架构的预览包用于原生验证。

Linux 当前版本收到 `SIGTERM` 时先请求正常关窗，给会话保存和服务退出留出机会。验收要求正常终止返回 0，强制终止的独立场景确认收到 `SIGKILL`。两种场景都要求原有子进程在宿主退出后 15 秒内结束，包括 WebKit、后端和 CodeLens。

## v1.3.0 项目档案、启动与升级

[发行包与校验文件](https://github.com/2722039978-source/Noosphere/releases/tag/v1.3.0) · [标签构建与测试结果](https://github.com/2722039978-source/Noosphere/actions/workflows/ci.yml?query=branch%3Av1.3.0) · [更新记录](CHANGELOG.md)

| 系统 | 发行包 | 升级检查 |
| --- | --- | --- |
| Windows x64 | 安装器和完整便携 ZIP | 从 v1.2.0 原位升级安装器，检查启动、卸载与重装 |
| Linux x64 | deb 和 AppImage | Ubuntu 22.04 下从 v1.2.0 原位升级 deb，在 X11 下验证桌面应用 |

升级测试使用隔离的示例数据。升级自己的工作区前，请先[备份数据](README.md#更新备份与恢复)。便携版请解压到新目录，保留完整的配套文件。macOS 预览构建单独检查，不列入此次稳定版下载。

Linux 原生测试在独立目录启动程序，检查 Go 服务和 CodeLens 就绪，并在当前版本中检查工作区与模型列表请求已由后端处理。Wayland 还需呈现实际窗口和画面。测试分别发送终止信号和强制结束信号，检查原进程树内的子进程在宿主退出后 15 秒内结束。Windows 另测后端意外退出后的恢复和正常关窗。

下载后将文件的 SHA-256 与同一发行页的 `SHA256SUMS.txt` 比对。Windows 可用 `Get-FileHash .\文件名 -Algorithm SHA256`，Linux 可用 `sha256sum 文件名`。核对构建来源时，将构建清单中的源码提交与标签指向的提交比对。

### 项目页性能复测

在同一台 Windows 电脑上使用 Chromium、SwiftShader 和生产构建，窗口为 1440 × 930，画质选自动。模拟桌面接口返回三个项目，每个项目有 40 条任务、一条待审批。对照组是本次优化前已带新三维界面的开发版，不能据此推算 v1.2.0 用户的提速比例。

| 一轮启动与停留中的观测项 | 优化前 | v1.3.0 |
| --- | ---: | ---: |
| 任务列表请求 | 12 | 6 |
| 逐任务读取操作明细 | 240 | 0 |
| 静止悬停期间的 WebGL 绘制调用 | 6,052 | 0 |
| 正确显示待审批标记的项目 | 3 | 3 |

将鼠标移到画布上，场景就绪后等 4.2 秒，再统计 4 秒内的 WebGL 绘制调用。列表和明细请求从进入页面起累计。移动指针后应恢复绘制，按方向键和回车仍可进入所选项目。[项目档案回归测试](frontend/tests/notebook-archive.cjs) 覆盖休眠、唤醒和审批显示。

绘制调用数反映静止期间是否还在重绘。SwiftShader 等软件渲染器使用透明材质和环境反光，跳过额外的全场景折射绘制。硬件加速下选择高画质可以使用完整分辨率的折射和阴影。首次加载三维资源、编译着色器、索引和本地模型推理仍会占用资源。实际 CPU、显卡占用和启动时间受硬件、驱动、缓存及项目规模影响。

## v1.0.1 开放模型库

PR #16 的 Windows x64 作业在等待 WebView2 CDP 时耗尽 45 秒，日志显示后端启动约耗时 54 秒。该结果说明 CDP 截止时间可能早于应用初始化完成。开发分支让 WebView2 分配调试端口，从独立用户资料目录读取端口，并核对本机 WebSocket 地址、监测进程提前退出、记录耗时。启动探测有 120 秒上限，后续打包应用页面和 IPC 断言继续执行。 [Windows 原始作业](https://github.com/2722039978-source/Noosphere/actions/runs/45861263617/job/140052595162)

三个 Unix 作业在本地引擎测试的 CustomLlama 平台支持断言处失败。开放模型库在这三个目标使用系统文件选择器、对应架构的运行时与 Unix 子进程管理。固定官方便携包的目标范围仍为 Windows x64。运行时是否安装、模型是否可加载及是否有可用加速设备需要分别验证。 [Linux x64](https://github.com/2722039978-source/Noosphere/actions/runs/45861263617/job/140052595018) · [macOS x64](https://github.com/2722039978-source/Noosphere/actions/runs/45861263617/job/140052594386) · [macOS ARM64](https://github.com/2722039978-source/Noosphere/actions/runs/45861263617/job/140052594974)

桌面交付矩阵包含 Windows x64、Linux x64、macOS x64 和 macOS ARM64。前端浏览器检查使用模拟 IPC 验证批量导入、运行时授权、精确模型切换、流式对话、附件能力限制及移除记录。真实驱动、量化、内存压力和模型精度需用对应宿主与实际权重验证。下表为已发布 v1.0.0 的历史证据。 [交付工作流](.github/workflows/ci.yml) · [模型兼容说明](MODEL_GUIDE.md)

### Windows 本机实测

在 Intel Arc A580（运行时报告 8098 MiB）上，使用固定版本 b12815 和 SmolLM2-135M-Instruct Q4_K_M 分别测试了 Vulkan 与 SYCL。两次成功运行均报告 31/31 层卸载，返回实际生成内容及流式结束标记，停止后释放监听端口。SYCL 首次冷启动在预热阶段超过测试的 120 秒等待时间，重试成功。CPU 另经桌面原生导入、按需安装、端口归属校验和 Go 网关流式对话验证。SmolVLM-256M Q8_0 搭配单独登记的官方 Q8_0 投影器，通过桌面附件上传 128×128 红色 PNG 后，流式回复为 “Red.”。不同驱动、模型和加速设备仍需分别验证。

## 1.0 实施与验收

`v1.0.0` 的正式发行目标为 Windows x64 和 Linux x64。下表记录实际分发文件的原生验收。 [正式发行](https://github.com/2722039978-source/Noosphere/releases/tag/v1.0.0)

| 目标 | 交付件 | 已取得的证据 |
| --- | --- | --- |
| Windows x64 | NSIS 安装器、完整便携 ZIP | 安装器通过从 v0.9.0 原位升级、卸载与重装。便携包通过原生 WebView2、Unicode 路径和真实 OpenVINO CPU 模型对话。用 v0.9.0 后端创建的数据核对了会话模型绑定、工作区、项目约定、任务、附件和隔离恢复。 [Windows 构建与验收](https://github.com/2722039978-source/Noosphere/actions/runs/45232545703/job/137895851301) · [HTTPS 模型接入](https://github.com/2722039978-source/Noosphere/actions/runs/45245263553) |
| Linux x64 | AppImage、deb | Ubuntu 22.04 上的 deb 通过 v0.9.0 原位升级及 Secret Service 凭证重启读回。两种包都通过 X11 离线启动和仅 Wayland 的 Weston 窗口检查。AppImage 使用 extract-and-run 验收。普通 FUSE 启动依赖宿主图形运行库。 [Linux 构建与验收](https://github.com/2722039978-source/Noosphere/actions/runs/45232545703/job/137895851881) · [HTTPS 模型接入](https://github.com/2722039978-source/Noosphere/actions/runs/45244554470/job/137937772601) |

项目任务的自动验证覆盖模型绑定、审批单次消费、外部编辑冲突、取消和重启恢复。真实模型工具调用与模型连接分别取证。项目测试以当前用户权限运行。 [使用和数据边界](README.md#模型与数据)

## 发行来源

两目标的包均从干净提交 `564ad1f93549b0a05d4cdfa6f19e5bbddfd6d5a0` 构建，保留各目标的原始 `build-info`。正式标签指向其子提交 `8a1ea43d2d3de77e0d0d94f0c0f39a84b5de5a3e`。两提交的源码树均为 `47eed7d21151c407605f617585ca5e73eb7c3ebf`。本页随主分支维护，标签保存对应安装文件的源码快照。 [构建提交](https://github.com/2722039978-source/Noosphere/commit/564ad1f93549b0a05d4cdfa6f19e5bbddfd6d5a0) · [标签提交](https://github.com/2722039978-source/Noosphere/commit/8a1ea43d2d3de77e0d0d94f0c0f39a84b5de5a3e)

发行目录的 `SHA256SUMS.txt` 覆盖四个包与构建清单。 [SHA-256 清单](https://github.com/2722039978-source/Noosphere/releases/download/v1.0.0/SHA256SUMS.txt)

## 构建依赖

Windows 使用 PowerShell 7、Visual Studio C++ 桌面工具链和 WebView2。Ubuntu 22.04 构建需要 GTK 3、`libwebkit2gtk-4.1-dev`、`libappindicator3-dev`、`librsvg2-dev`、`libxdo-dev`、`libfuse2`、`patchelf` 和 `xz-utils`。 [构建命令](README.md#开发和构建)

## 历史验收

早期候选的包范围、运行记录与当时的限制按对应版本保留。 [v1.0.0-rc.2 发行记录](https://github.com/2722039978-source/Noosphere/releases/tag/v1.0.0-rc.2) · [历史验收档案](https://github.com/2722039978-source/Noosphere/blob/4f9380b638873f66732212f83e12ff0d3e3a0f4d/CROSS_PLATFORM_ACCEPTANCE.md) · [v0.9.0 发行记录](https://github.com/2722039978-source/Noosphere/releases/tag/v0.9.0)

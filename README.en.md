<img src="frontend/public/noosphere-mark.png" alt="Noosphere" width="96">

# Noosphere

[简体中文](README.md) · **English**

Noosphere is a local-first AI workbench. Each project keeps its own chats, tasks, memory and sources. Reopen a folder to pick up the conversation or review a task in progress.

[Download the stable release](https://github.com/2722039978-source/Noosphere/releases/latest) · [Model guide](MODEL_GUIDE.en.md) · [Release notes](CHANGELOG.md) · [Desktop verification](CROSS_PLATFORM_ACCEPTANCE.en.md) · [Performance measurements](PERFORMANCE_1.4.en.md) · [Report an issue](https://github.com/2722039978-source/Noosphere/issues)

**Switch to English** in 设置 → 界面语言 / Language. Choose **English**. The setting takes effect immediately and stays on this device. Your messages, project names and model responses keep their original language.

## Get started

1. Download the Windows x64 installer or extract the entire portable ZIP and start `Noosphere.exe`. The portable edition uses the system WebView2 Runtime. On Linux x64, install the deb with `sudo apt install ./Noosphere-1.4.0-linux-x64.deb` or mark the AppImage executable and launch it. Match the filename to your download.
2. Start a local model or add a cloud provider in **Models → API connections**. Use the model menu below the chat input to switch between local and API models.
3. In **Projects**, choose **Open folder** or open the detected folder. The list is sorted by last use. Select a row with the arrow keys and press Enter. If you quit inside a project, Noosphere restores it on the next launch.
4. Ask a question, attach files or type `@` for project sources. Press `Ctrl+K` to search commands and project content, `Ctrl+\` for the inspector and `Ctrl+Shift+O` to return to Projects.

Linux packages are tested on Ubuntu 22.04. AppImage uses FUSE and the system graphics libraries. Without FUSE, try `./Noosphere-1.4.0-linux-x64.AppImage --appimage-extract-and-run`.

## A tour of the workbench

These screenshots show Windows x64 v1.3.0 with sample projects, attachments and a local demo connection. The project list works before the 3D archive finishes loading.

![Project archive in wave layout with a project selected](screenshots/v1.3.0/project-archive.png)

If opening Projects feels slow, use the quality control in the bottom right. **Low** reduces graphics workload. **Static** keeps the list and keyboard controls available without WebGL. In Auto mode, drawing stops once motion settles under a stationary pointer.

<details>
<summary>Möbius layout, source citations and connection checks</summary>

Switch between Wave and Möbius at the bottom. Choose Inspect to examine the selected cassette.

![The same projects in the Möbius layout](screenshots/v1.3.0/project-loop.png)

Select a citation to see the saved passage and line numbers in the inspector.

![Chat with an attachment citation and source inspector](screenshots/v1.3.0/workspace-sources.png)

Use Connection check to test a local model independently of your main chat.

![A separate test conversation with a local model](screenshots/v1.3.0/model-space.png)

</details>

## Work with several models

Configure two connections, select a lead model in chat and choose **Collaborate** or type `/collaborate`. Review the connection, materials and permissions for each role before sending. With a single model, explicitly confirm sharing one connection across roles. Each step still makes its own request.

This Windows x64 v1.4.0 example compares two shorebird survey notes in Research mode. Atlas and Tide are local demo connections. Each row shows which materials the role will receive before you send.

![Research mode with a lead, a researcher, two field notes and local-only sharing](screenshots/v1.4.0/research.en.png)

| Mode | Try asking | What to review |
| --- | --- | --- |
| Research | Attach two API specifications. Ask for changes to parameters, limits and migration risks, with both passages for each conflict. | Open citations to verify versions and excerpts. Add a verifier to look for counterexamples. |
| Writing | Paste a story. Ask for edits to the second paragraph only, preserving names and chronology. | Compare versions, edit manually, rewrite a selection or export Markdown. |
| Coding | In an authorized project, ask for a failing test for an empty configuration value, a fix and a rerun of the original tests. | Choose a tool-enabled executor and keep review enabled. Check the diff and verification results before writing. |

Automatic assignment recommends read-only work. Explicitly choose Coding to edit a project. Once a task is registered, the composer returns to normal chat. Check progress in the original chat or Tasks. Regular chat and single-model Agent runs work with collaboration off. See [recipient scope](MODEL_GUIDE.en.md#collaboration) and [execution and recovery](AGENT_DELIVERY.en.md#collaboration).

## Explore a project and check answers

In **Sources**, build an index, browse the file tree, find definitions and inspect static relationships. Ask where the application starts or how configuration loads. Use `@` to select a file or symbol and open citations to jump to the lines behind an answer. Refresh the index after edits. Static relationships depend on parser and index coverage. REA reads PE imports and Go build metadata for project files up to 64 MiB.

Drag documents, logs, code or text-based PDFs into chat. Attach two requirements documents and ask which acceptance criteria changed. Matching excerpts keep filenames, page or line references and source hashes. Local models can use these excerpts too.

## Turn a chat into a task

Type `/` and choose **Convert to task**, or create one in **Tasks**. Review commands and edits before approving, requesting changes or rejecting a proposal. The timeline keeps goals, steps, decisions and results. Reopen a completed task for follow-up questions.

With a linked folder, a tool-enabled model and workspace authorization, Agent can edit and test a private copy. Review mode shows changes before writing. Deliveries containing deletions or failed verification require confirmation. Windows uses AppContainer and Linux uses bubblewrap. Task history explains blocked commands if isolation is unavailable.

Review exit codes, checks, unified diffs and output files. Add instructions, pause or resume, or extend the budget. After an interruption, resume the original task. If a command outcome is unknown, Agent checks the working copy first. Undo restores files written in that run. Conflicting manual edits are kept and reported.

Install official Agent tools in Settings to generate editable PPTX and DOCX files, PDF, PNG and HTML. The delivery card lists actual checks. Windows uses embedded Office thumbnails. Linux can render pages with the required components. Chinese PDF and image output requires suitable local fonts. [Agent implementation and verification](AGENT_DELIVERY.en.md)

## Keep useful project memory

Use `/remember` to propose a build command or pre-commit checklist. Confirm it to save it in this workspace. In **Memory**, review the source, edit, pause or delete the record. You can compare a suggested revision before accepting it.

## Models and data

- Import GGUF weights or scan a folder under **Local models**. Authorize an existing llama-server or install a compatible runtime. Advanced settings include the device and optional vision projector. JPEG and PNG input requires verified vision support. Ollama and LM Studio are also supported. Model weights are obtained separately.
- Cloud connections include DeepSeek, OpenAI, Claude, Gemini and compatible APIs. The selected API receives the conversation and supplied context. Chat binding takes precedence over the workspace default, then the global default. Unavailable choices show an error. Running tasks retain the model they started with. Chat and tool support are verified separately. Noosphere manages only the inference processes it owns.
- Attach up to three files per message, up to 200 MiB each. Originals and indexes share a limit of 640 MiB per chat and 2 GiB overall. Supported encodings include UTF-8, UTF-16 with BOM and GB18030. Text extraction covers up to 100 PDF pages and 1 MiB of text. OCR and vision have separate limits. Removing drafts or chats cleans up the corresponding attachments.
- **Runtime status** shows available hardware metrics. **Experiments & datasets** supports local evaluation with compatible Ollama, llama.cpp or optional [Windows OpenVINO](scripts/openvino/USAGE.txt). Reports preserve model identity, tasks, parameters and observations. Unavailable measurements remain unknown. **Releases** shows evidence and simulations. Results apply to the tested conditions.

## Update, back up and restore

Settings → About shows the data folder. Export chat JSON in Chat backup for conversations and saved excerpts. Before upgrading, quit and retain the data folder and WebView profile as well. These preserve original attachments, workspaces and tasks. When moving between systems, import chats, reconnect folders and models, restore credentials and rebuild indexes. Old approvals remain read-only.

Updates selects a package by installation type, OS and architecture, verifies size and SHA-256 and exports chat JSON. Quit before replacing the app. If a portable folder already contains `config.yaml`, verify its data folder first.

With the app closed, use `bin/noosphere-backend` or `bin/noosphere-backend.exe` from the installed resources. Supply absolute paths.

```text
noosphere-backend -config "<app-data>/config.yaml" -backup-data
noosphere-backend -restore-data-from "<snapshot>" -restore-data-to "<new-nonexistent-folder>"
```

Snapshots include configuration, SQLite and companion files, attachments, task storage and the model registry since v1.0.1. Keep weights, projectors and runtimes separately. Restore verifies the manifest and hashes before writing a new folder. Use `NOOSPHERE_DATA_DIR` to inspect it. For a rollback to v0.9.0, use the pre-upgrade snapshot and matching WebView profile or chat JSON. Windows Credential Manager and Linux Secret Service store API credentials. Reauthorize connections on a new machine.

## Build

Use the target architecture’s native host, Git, the repository’s pinned toolchains and system WebView dependencies. Windows requires PowerShell 7 and Visual Studio Desktop development with C++. [Version](scripts/build-config/VERSION) · [Node](scripts/build-config/.node-version) · [Python](scripts/build-config/.python-version) · [Rust](desktop/rust-toolchain.toml) · [Go](backend/go.mod) · [Targets](scripts/platform-targets.json)

```powershell
pwsh -NoProfile -File scripts/setup.ps1 -InstallBrowser
pwsh -NoProfile -File scripts/dev.ps1
pwsh -NoProfile -File scripts/test.ps1 -Browser -Rust
pwsh -NoProfile -File scripts/build.ps1
pwsh -NoProfile -File scripts/package.ps1
```

Run each step separately. Local Windows builds go to `release/app/`. Use `Start-Noosphere.cmd` in the repository or release folder. Packaging writes the installer, ZIP, manifest and checksums to `artifacts/<version>/`.

On Ubuntu 22.04 x64 install GTK 3, WebKitGTK 4.1 and the [packaging dependencies](CROSS_PLATFORM_ACCEPTANCE.en.md).

```sh
node scripts/desktop.mjs setup linux-x64
node scripts/desktop.mjs doctor linux-x64
node scripts/desktop.mjs dev linux-x64
node scripts/desktop.mjs test linux-x64
node scripts/desktop.mjs package linux-x64
```

The app bundles private Python and Node runtimes for parsing and artifact analysis. Project tests use the approved project toolchain. Local inference requires an engine and weights.

| Directory | Responsibility |
| --- | --- |
| [frontend/src](frontend/src) | React and TypeScript workspace |
| [desktop/src-tauri](desktop/src-tauri) | Rust host, window, file selection, services and updates |
| [backend](backend) | Go gateway, workspaces, attachments, tasks and evaluation |
| [backend/python/codelens](backend/python/codelens) | Python source analysis and indexing |

[Desktop CI](https://github.com/2722039978-source/Noosphere/actions) · [MIT license](LICENSES/MIT.txt)

## Credits

The project archive uses the array, cassette model, materials and camera foundations of [RhineLabUI](https://github.com/LBEILC/RhineLabUI), visually inspired by the Rhine Lab terminal in Arknights. Names, marks, settings and designs belong to their respective rights holders. [MIT notice](frontend/public/assets/RhineLabUI-LICENSE.txt)

- [REA](https://github.com/morluto/rea) and dependency licenses ship with the analysis component.
- [PDF extraction and text decoding licenses](frontend/public/assets/Attachment-Dependencies-LICENSE.txt)
- MiSans [credits](frontend/public/fonts/NOTICE.txt) and [license](frontend/public/fonts/MiSans-license.pdf)
- Model vendor icons [sources and trademarks](frontend/public/model-brands/NOTICE.txt) and [license](frontend/public/model-brands/LICENSE.txt)

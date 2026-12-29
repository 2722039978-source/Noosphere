# Model guide

[简体中文](MODEL_GUIDE.md) · **English** · [Desktop verification](CROSS_PLATFORM_ACCEPTANCE.en.md)

## First GGUF model

1. Open **Models → Local models → Import GGUF**. Select one or more files, or use **Scan folder** to include subfolders. Review skipped files and read errors.
2. Select a model. If it needs a runtime, expand **Inference runtime** and select a detected executable or locate llama-server. Verify its path and digest in the authorization dialog. Noosphere checks version and devices after approval. **Install official runtime** downloads, verifies and registers the build for your platform.
3. In **Advanced model settings**, rename the model, select an authorized runtime and device, and adjust context and GPU offload layers. Models can share a runtime. Automatic selection prefers available authorized builds reporting accelerators and considers detected free VRAM.
4. Choose **Start and use**. Noosphere checks the listening process and model alias, then verifies inference for chat. Automatic startup applies to the selected model and load settings. Startup can be canceled.
5. Switch models in the chat menu. When switching GGUF files the app shows which managed model will stop. Finish or stop any active generation first. Use **Advanced options** under Local models for stop, restart and logs.

Little-endian GGUF v2 and v3 files with tensors are supported. Select the first shard and keep the remaining shards accessible. The runtime must support the architecture and quantization.

Import registers the original absolute path, metadata, size and modification time. Weights stay in place. After a move, locate the file again to retain the model ID. Removing a library entry keeps files on disk and historical chat references. Saved gateway connections can be removed separately under API connections.

## Providers and protocols

| Source | Setup | Checks |
| --- | --- | --- |
| Cloud or proxy | Models → API connections → Manual setup | Provider protocol, endpoint, actual model ID and optional key. Scan to read advertised models. |
| Ollama or LM Studio | Load the model in its original app and rescan in Local models. | Local service identity, served model and readiness. Externally started services stay under their original app’s control. |
| Your own GGUF | Import files or scan a folder. | Metadata at registration, authorized runtime and model ID at load. |
| Official portable models | Windows x64 → Local models → Advanced options → Choose model folder | Individual distribution manifests, file integrity and launch settings. |

API connections lists configured and discovered models. **Edit settings → Advanced connection settings** includes temperature, top_p, output budget, output length field and tool protocol. Unspecified capabilities stay unconfirmed. If a server rejects a parameter, inspect the diagnostic stage, HTTP status and error before editing. Model details include declared support for tools, vision, streaming, reasoning and structured output. The gateway adapter and service behavior determine actual availability.

Text models can receive excerpts from text, code and PDFs plus retrieved project sources. Workspace permissions and approvals still apply. Tool calls start disabled for newly imported GGUF models. Enable them explicitly after checking support and verify with a real task. If the model cannot handle a request, the app keeps your selection and reports the issue.

## Collaboration

1. Save API connections or connect local services. Test local models in **Connection check**. Text roles need chat support. The coding executor also needs an enabled and functioning tool protocol.
2. The current chat connection is the lead. Choose **Collaborate** to review each role’s model and connection ID. Add a third role if needed. **Adjust** lets you edit responsibilities, preferences and visible materials. Save presets per workspace and recheck recipients on reuse. Names and connection IDs alone cannot establish independent weights.
3. **Local only** restricts recipients to loopback endpoints. Verify that any proxy you run also keeps requests local. If memory fits one model, explicitly share its connection across roles or manage residency yourself. Tasks do not stop other services to free VRAM.
4. All roles receive the goal. The role card controls chat history, indexes, selected code, confirmed memories, attachments and images. The lead receives prior results. An editor needs permission for the draft’s source materials. Coding roles share selected sources, the draft and verification evidence. Only the executor uses project tools. Review external API recipients explicitly. There is no automatic fallback to another model.
5. Research uses local indexes and source excerpts. It does not initiate web searches or remote embedding requests. Check versions, lines and pages behind a citation. A valid citation confirms a source exists. Check whether it supports the claim. Unselected material, unextracted pages and content outside the context window are excluded.

Original images go only to authorized vision roles. Text roles may use readable material, image identifiers or authorized descriptions from earlier roles. External HD OCR in collaboration requires Coding, external access and approval by file and purpose. Local-only mode excludes it. Writing versions and pending edits stay in local chat storage. Markdown export requires no project write permission. Collaboration never confirms long-term memories automatically.

**Usage and charges.** Expand **Roles, evidence and decisions** to see model calls, HTTP attempts, reported usage and estimates. A role may make multiple requests. Cost may be unknown when a service omits usage or the connection fails. Check the provider bill for actual charges. Turning off collaboration returns the next message to the chat model. Stop a registered task separately.

## Vision and OCR

Select the matching projector under the main model’s advanced settings. Registration checks GGUF type and compares output and embedding dimensions when both are available. The runtime verifies compatibility at load. Reload after changing projector or runtime. On failure, check engine logs and the publisher’s recommended pairing and runtime version.

Chat accepts up to three attachments, with JPEG or PNG originals up to 8 MiB each. If the message is empty the app supplies a request to analyze the files. OpenAI, compatible endpoints, Ollama, DeepSeek, Anthropic Claude and Google Gemini adapters use the connection’s vision capabilities. Chat Completions and Responses request high detail. Claude and Gemini embed images in their native formats. Providers may impose additional limits.

Official `deepseek-flash` and older Flash aliases default to vision enabled. Connection settings can override the default. Other models use configured or reported support. Agent tasks can accept images when vision and structured tools are available. With DeepSeek Flash, Agent v2 may receive a rendered `preview_image` after `present` to inspect the file. [DeepSeek vision](https://api-docs.deepseek.com/zh-cn/guides/vision/)

### DeepSeek HD OCR

Save an enabled official DeepSeek connection and API key using `https://api.deepseek.com` or `https://api.deepseek.com/v1`. Enable DeepSeek HD OCR in the attachment area. Sending a regular chat uploads selected compatible originals to DeepSeek and makes the recognized text available as citations. Agent v2 requests file-specific approval through `deepseek_ocr` first. OCR is billed separately. [DeepSeek OCR](https://api-docs.deepseek.com/zh-cn/guides/ocr/)

JPEG and PNG are limited to 8 MiB each. PDF, DOCX and PPTX support up to 100 MiB each. Layout-aware results are returned by page. Check filenames and page numbers in the citations. You may attach scanned PDFs or Office files locally before choosing OCR.

### Reasoning and output limits

Enable or disable reasoning in advanced settings. Leave it unset for the service default. Expand reasoning separately in a reply. Agent resumes the current turn’s reasoning state after a pause or restart. New user instructions remove the prior turn’s reasoning from the next request. With older checkpoints the app finishes recorded tool calls and continues from an observation summary. [DeepSeek reasoning](https://api-docs.deepseek.com/zh-cn/guides/thinking_mode/)

Chat and Agent tool turns default to 8,192 output tokens. Smaller declared contexts reserve space for input. Connections allow up to 131,072 output tokens subject to service support. Agent includes complete recent turns within an initial 48 KiB budget. Longer goals are available in pages through `read_instructions`.

## Hardware and runtimes

**Runtime status** shows CPU, memory, available GPU information and runtime processes. Advanced settings suggest context length and show available device information. Weights, KV cache, overhead and concurrency all consume memory. Verify the chosen combination by loading and running it.

| Platform | Available options |
| --- | --- |
| Windows x64 | CPU by default, plus Vulkan, SYCL and CUDA 12.4. Official portable models retain separate settings. |
| Linux x64 | Compatible Linux ABI required. Ubuntu x64 CPU by default, plus Vulkan, SYCL FP16 and CUDA 12.8. |
| macOS x64 | Intel CPU build or a compatible authorized executable. |
| macOS ARM64 | Apple Silicon Metal build. Available devices depend on detection. |

The installer selects a pinned [llama.cpp release](https://github.com/ggml-org/llama.cpp/releases/tag/b12815), verifies size and SHA-256, then extracts to `inference-runtimes` under the data folder. Downloads require network access, disk space and system extraction tools. You can authorize an existing offline binary instead. Use **Detect devices** to refresh available VRAM and device records. The build, drivers and external libraries must be compatible.

## Troubleshooting

| Symptom | Action |
| --- | --- |
| Missing runtime after import | Keep the model entry and install or authorize a runtime. |
| Weights, projector or executable changed | Locate weights, reselect the projector or verify and reauthorize the program. |
| Port conflict or service identity mismatch | Custom GGUF defaults to `127.0.0.1:18789`. Stop the conflicting service in its own app and rescan. |
| Load failure or low VRAM | Review logs, check architecture and runtime, shorten context, reduce GPU layers or choose a smaller quantization. |
| Verification failed | Check the exact ID, protocol, endpoint and credentials. Review the failed stage before retrying. |
| Existing connection cannot be found during testing | v1.3.0 corrected IDs containing `/`, `?` or `#`. Keep the original ID and test the connection after upgrading. |

Folder scans run on request. Regular status checks reuse metadata and compare file size and modification time. Replacements preserving both may go undetected. Verify the source of your weights. Executable authorization is separate. The executable and relevant adjacent libraries are checked by digest before launch. Reconfirm automatic startup after changing paths, file markers, devices, context or other load settings.

## Upgrades and credits

The registry is `model-library.v1.json` in the data folder. A missing registry starts empty. Damaged or newer registries produce an error. Existing connections remain usable with the new optional fields. Quit before backup. Backend snapshots include registration, configuration and workspace data. Preserve WebView profiles, weights, projectors and runtimes separately. Relocate moved files and reauthorize changed binaries after checking their origin. [Backup and restore](README.en.md#update-back-up-and-restore)

Thanks to casen1955 for examples of GGUF selection, startup by weight file and CUDA multimodal use. Official package verification stays in place. Custom models use separate weight registration, runtime authorization and exact alias checks. [PR #16 and contributor verification](https://github.com/2722039978-source/Noosphere/pull/16)

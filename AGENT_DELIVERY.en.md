# Noosphere desktop Agent v2

[简体中文](AGENT_DELIVERY.md) · **English**

Link a local project, authorize its workspace and select **Convert to task** in Chat. Agent edits, builds, tests and generates files in a private working copy. Follow progress on the task card, send instructions or switch to review mode. Before writing, the host checks the real workspace against the verified versions.

## Permissions and delivery

| Decision | User experience | Scope |
| --- | --- | --- |
| Allow | Work proceeds and appears in task history. | Read, write, rename, generate, run isolated commands and verify within the copy. Automatic mode may deliver ordinary edits. |
| Ask | Review the action or full diff and approve or reject it. | Review-mode writes, deletions, failed verification, dependency downloads pinned by URL and hash, and enabled native development service actions. |
| Deny | Tool feedback explains the refusal. | Out-of-scope paths, credentials, links and unsupported tools. The host checks again at read, write and execution boundaries. |

Authorization binds a canonical folder and its OS identity. Before delivery, the host rechecks inputs and destinations. If another program changed an input, Agent updates the draft and repeats affected checks. When both sides edited a path, the user’s version stays in place. Agent gets the baseline, proposed and current versions for a merge. Approval expires when the draft changes.

A manifest covers the entire run. Writes are atomic per file. After interruption, the journal distinguishes applied actions from unknown outcomes. Resume verifies actual state, and partial writes can be reverted. **Undo all file changes from this run** checks post-write hashes and file identities across the set before restoring previous versions. Conflicting later edits are retained. Service changes have their own records and restore controls.

## Collaboration

Collaboration uses the existing `kind=agent`, `engine_version=2` queue, events, controls and checkpoints. It starts only with an explicit `collaboration.version=1` request. The lead follows the chat binding. Auxiliary connections are scoped to this task. Admission checks recipients and capabilities. Resume checks fingerprints again. Research and writing have no working copy or permission to publish. Coding requires workspace authorization, tool policy and host checks.

| Mode | Steps |
| --- | --- |
| Research | The researcher gathers evidence. An optional verifier looks independently for conflicting evidence. The lead reviews sources and completed versions before combining findings. |
| Writing | The writer drafts. An optional editor reviews each passage. The lead finalizes and also edits in a two-role setup. Original, revised and manual versions retain their notes. |
| Coding | In a three-role team the reviewer checks sources first. Only the executor edits the copy. The reviewer then inspects actual changes and checks. The lead summarizes and handles review in a two-role setup. At most one rework round is allowed. |

Review precedes the host’s write lease. The reviewed version includes the manifest, checks, user instructions and rework version. The first line must be `PASS`, `REWORK` or `HOLD`. Other text is advisory. Missing markers, incomplete diff coverage and unresolved disagreements require human review. A model cannot approve protected tools or writes on your behalf. A required call failure pauses work. Rejection leaves an unpublished record. The host determines delivery status.

Expand a step to review materials, versions, the served model and errors. Registration means queued. If the view disconnects, the worker continues. Pause to add requirements or reconfirm connections. Extend an exhausted budget when appropriate. Reassigning an auxiliary role requires reviewing recipients. Only the original chat connection can be reconfirmed for the lead. Switch the chat back if necessary.

Completed steps with unchanged inputs can be reused. Changes invalidate dependent results. An interrupted provider call may already have incurred charges. Resuming retries unfinished stages. Unknown tool outcomes require checking the draft and journal. Ordinary restarts support continuation. Restored backup history is read-only.

## History and reconnecting

Hover over the Tasks icon or focus it with Tab and press Enter. In a narrow window, open **Projects and chats** first. In All, select **Load earlier tasks**. A `+` means more records exist. Pending and active filters check older tasks independently. Open a task to see the timeline or continue the conversation.

Registration frees the chat composer. Temporary observation failures retry twice. Use **Reconnect to task** to resume from the last event cursor without repeating model calls. To stop work, use the task controls. Chat JSON contains saved answers and citations. Open the original workspace for incomplete tasks.

## Components

| Source | Responsibility |
| --- | --- |
| `backend/internal/collab` | Validate roles, assemble recipient-specific materials, reserve budgets and coordinate handoffs. |
| `backend/cmd/server/collaboration*.go` | Integrate the gateway, attachments, memory and Agent. SQLite links each collaboration to one Agent session. List rows return the mode. Details include progress. |
| `backend/internal/agent/core` and `contract` | Execution loop, context compaction, budgets, repeated actions, confirmation, resume and checkpoints. File reads support line ranges and UTF-8 offsets. File search supports line numbers. Writes use optimistic hashes. |
| `backend/internal/agent/host` | Access grants, private drafts, hashes, conflicts, delivery and undo. Checks OS roots, links, identities and atomic operations. Ordinary project configuration files are allowed. Git internals, credentials, environment files and private data are protected. The private baseline includes uncommitted work. |
| `backend/internal/agent/sandbox` | Windows LPAC and Job Objects with a versioned read-only toolchain cache. Linux bubblewrap with project dependencies mounted read-only. Command output is paged. |
| `toolpack`, `artifact` and `render` | Editable slides and documents, PDF, PNG and HTML generation, thumbnails, previews and validation. |
| `backend/internal/workspaces` and `backend/cmd/server` | Durable events, controls, model and tool turns, checkpoints, approvals and delivery state. |
| `frontend` and `desktop/src-tauri` | Launch, permission, budgets, review, previews, downloads and undo. Tauri uses authenticated local endpoints and writes files to the selected location. |

## Budgets and checks

The standard budget is 48 model requests, 160 tool calls, 200,000 tokens and 30 minutes of active execution. The extended preset increases limits. Commands default to two minutes and 4 MiB of logs. Working copies support files up to 200 MiB. Snapshots are capped at 2 GiB. Large edits use isolated commands above the 1 MiB direct editing limit. Budget exhaustion or host changes preserve a checkpoint.

Dependencies require approval of the exact source and SHA-256 before entering the private cache. Commands receive restricted filesystems and no external network or gateway credentials. Selected source files may go to the chosen model. Vision sampling requires a vision connection.

PDF previews use local WebAssembly. Windows uses embedded Office thumbnails. Linux supports isolated rendering with LibreOffice and bubblewrap. Static HTML previews disable JavaScript. Windows needs the optional renderer and Linux a supported Chromium installation. Long documents and decks use sampled pages. Delivery cards identify completed checks.

Run the Go checks from `backend`.

```sh
go test -count=1 ./internal/collab ./cmd/server -run "Collaboration|RoleGraph|AtomicReservation|PromptAndRebind|OptionalUnavailable"
```

Run these from the repository root with an extracted Windows package in `Noosphere`.

```sh
node --test scripts/agent-observer-regression.mjs
node --test frontend/tests/workspace-run-pages.test.mjs frontend/tests/agent-transport.test.mjs frontend/tests/chat-workspace-runtime.test.mjs
node scripts/verify-browser.cjs
python scripts/test-agent-delivery.py --backend Noosphere/bin/noosphere-backend.exe
node scripts/verify-desktop.cjs Noosphere
```

History tests include 105 records with matching times, a new task inserted between pages, two approval flows and 405 interleaved events. The native smoke test uses a separate data folder.

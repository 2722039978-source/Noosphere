# Noosphere 1.4.0 desktop measurements

[简体中文](PERFORMANCE_1.4.md) · **English**

## Environment and baseline

Windows x64 with balanced power, Intel Arc A580, 1920 × 1080 at 280 Hz and 100% Windows scaling. Node 24.20.0, Go 1.26.5, Rust 1.98.1, Python 3.14.7 and WebView2 159.0.4402.78. Browser replays used a production frontend on Chromium 151 with a simulated desktop bridge. Native runs used optimized builds with separate data folders and WebView2 profiles. All projects, chats and model endpoints used test data. No paid inference was involved.

The baseline included `30c1a1c67e53d2788ddb98789eaf3a833f70099d` and 72 modified files plus 40 new files from the local collaboration work. The desktop and backend hashes were checked against the existing build. Its production source fingerprint matched the workspace at `742961FB211FFA9DB2423D96A227BD592F7D7A22D1EEF51785D0F19AEE9183B3`. Collaboration, task pagination and earlier stream optimizations were already present. The public v1.3.0 build would give a different baseline.

## Long chats and the command palette

Three fresh browser contexts each received ten synthetic replies containing Chinese, a table, 160 lines of JavaScript, a diff and 40 deltas spaced 6 ms apart. The replay exercised typing, copying code and reading earlier messages. Assertions covered order, final content, late events and returning to the latest message. Each round also exercised 30 full palette cycles.

The table shows median / P95 / maximum in milliseconds. Timers start when the browser receives a delta or keystroke, excluding model and network latency. A requestAnimationFrame callback (rAF) marks an opportunity to render. These numbers cannot measure when a physical screen presents the result.

| Timing | Baseline | Optimized |
| --- | ---: | ---: |
| First text to next rAF after DOM update, 30 replies | 37.8 / 40.7 / 62.2 | 2.4 / 7.8 / 9.6 |
| Code burst to DOM, 30 replies | 161.9 / 166.5 / 167.2 | 160.3 / 164.0 / 164.5 |
| Completion to final text and highlighting, 30 replies | 9.6 / 24.2 / 27.7 | 9.8 / 24.8 / 28.7 |
| Shortcut to palette mount, 90 cycles | 27.8 / 32.2 / 33.8 | 12.5 / 15.2 / 28.8 |
| Shortcut to next rAF after mount, 90 cycles | 30.0 / 34.3 / 35.9 | 13.6 / 16.3 / 30.8 |
| Escape to restored focus and scroll, 90 cycles | 34.3 / 40.8 / 43.1 | 17.8 / 21.0 / 24.5 |

| Browser metrics | Baseline | Optimized |
| --- | ---: | ---: |
| Style recalculation per 30 cycles, ms | 1041 / 1031 / 1031 | 559 / 578 / 572 |
| Layout per 30 cycles, ms | 19 / 19 / 19 | 18 / 20 / 19 |
| rAF intervals, ms | 3.6 / 14.4 / 53.5 | 3.6 / 10.7 / 71.4 |
| Above 16.67 ms | 4.9% | 0.9% |
| Above 4 ms | 8.1% | 9.3% |
| Above 3.57 ms | 68.4% | 68.5% |
| Main-thread long tasks, ms | 52 | — |

The two runs recorded 4478 and 4100 rAF intervals and 1 and 0 long tasks respectively. A dash indicates no recorded task. Timestamp rounding affects the 3.57 ms boundary at 280 Hz. Fewer intervals exceeded 16.67 ms, while the worst interval rose from 53.5 to 71.4 ms and the share above 4 ms also rose. Chromium Performance counters provided the style and layout totals. Concurrent builds and development runs were measured separately.

In a separate context, forced collection before and after every 30 of 90 palette cycles yielded 10713 / 10712 / 10712 / 10712 DOM nodes, 777 / 782 / 782 / 782 listeners and 15.8 / 16.3 / 16.4 / 16.5 MB of JS heap in the optimized build. Baseline heap readings were 15.4 / 16.4 / 16.6 / 16.9 MB. Some heap growth remained. A longer run could reveal other retention.

The baseline dismissed the palette on the first composed Escape in each round. Those interrupted openings were excluded from the 90 complete cycles. Closing time includes the Playwright checks for focus and scroll lock. Script time per 30 cycles fell from 697 / 703 / 698 ms to 183 / 188 / 180 ms. The replay also exercises rapid reversals, selection and cancellation separately.

Counting the actual first openings, including the interrupted ones, time to the next rAF was 44.7 / 46.2 / 46.9 ms before and 25.8 / 30.8 / 28.1 ms after. An independent rerun of the repository script measured a 2.8 ms median for 30 first fragments and 13.9 / 18.3 ms medians for 90 open and close cycles.

The active message now receives its first fragment immediately. Later fragments stay batched at 32 ms. Markdown updates use 80 ms for short replies and 160 ms for long replies. A pause leaves no recurring Markdown timer, and completion renders the final content. Long code blocks retain full text for copying and searching while the browser can skip offscreen layout. The palette code loads at idle and opening the overlay no longer rerenders the whole workbench. The palette subscribes to a stable conversation list. Collapsed collaboration steps mount their details on demand.

A separate development React Profiler run sent 100 deltas per round, 8 ms apart. In three rounds the active answer committed 30 / 30 / 30 times, with zero commits from older messages or the composer. This measures isolation. Production builds contain no profiler.

## Interaction and tasks

The browser timing tables above include the final Escape fix. The Windows startup and process samples below were recorded before this keyboard fix. When the palette detached above the inspector, the page briefly had no active Escape handler. Dispatching a second key at that instant missed 12 of 12 times before the fix and zero of 12 afterwards. Another 35 cycles with Tab and Shift+Tab kept the inspector open until the second Escape. The regression checks that focus returns, the scroll lock clears and no action is submitted.

- In the three baseline runs, Escape during IME composition dismissed the palette. All three optimized runs kept it open. Coverage includes Enter, rapid reopen, nested Escape, Tab and Shift+Tab, focus return, scroll lock, text selection and late content after cancellation. The tests use synthetic composition events. A physical IME candidate window was outside this run.
- The production replay cycled through model selection, collaboration settings, adding and removing attachments, the source drawer, settings and approval diffs 30 times each. Only the final explicit rejection submitted a decision. Alternating two projects 30 times triggered zero model calls. Research, writing and coding covered material boundaries, conflicting citations, passage edits, undo, draft diffs and rejection.
- A hidden task view received no new event reads across two 1.4 s polling intervals. It resumed at cursor 7. Closing the view left the task running. With 105 same-time tasks, a new task during pagination and 405 nonconsecutive events, tests checked earlier approvals, filters, navigation, reconnect and stale responses. Simultaneous subscriptions shared one task header read.
- The dark workbench remained available with either OS theme preference. Checks covered narrow windows, repeated resizing, low graphics, motion off, system reduced motion and WebGL failure. A WebView2 device scale flag simulated 150% without changing system settings.
- Language switching at 1280 and 390 CSS pixels preserved project names, messages and provider output. A reply finished during a language switch and remained available in the original chat with no extra request. The preference persisted after page reload. Manual setup and retry stayed available with a malformed model list. WebView2 also exercised switching to English, searching commands and restoring Chinese.

Two roles produced 80 fragments each at 26 ms and 33 ms intervals. During generation the replay selected text, opened commands, moved the caret and inserted Chinese text. It found one final conclusion. One sample included six detail and event reads totaling 248,838 serialized JSON bytes after registration, one submission and zero unexpected actions. The byte count measures the synthetic bridge and excludes inference and network traffic.

## Project archive

1440 × 930, automatic quality, SwiftShader, three projects with 40 tasks and one pending approval each. After the scene became ready, the pointer stayed on the canvas. A four-second sampling window began after a 4.2 s settling period. The browser retained its normal rAF behavior and device pixel ratio.

| Per round | Baseline | Optimized |
| --- | --- | --- |
| Idle WebGL draws | 0 / 47 / 0 | 0 / 0 / 0 |
| List requests since entering Projects | 9 / 3 / 9 | 9 / 6 / 6 |
| Per-task action requests | 0 / 0 / 0 | 0 / 0 / 0 |
| Projects showing a pending approval | 3 / 3 / 3 | 3 / 3 / 3 |

A delayed frame 4.789 seconds into the baseline produced all 47 draws. When the initial synchronous wait on a software renderer exceeds 250 ms, Auto now switches to the existing low-quality path earlier. The 720,000-pixel cap applies only to software rendering at low quality. Hardware and manually selected high quality retain their settings. In all three rounds pointer movement woke the scene and the arrow keys and Enter opened the second project. The 6.5 s list polling interval means first-frame stalls can change how many polls the window covers. The last two optimized runs matched the historical two batches of three projects. The first covered one more full batch. An earlier optimized replay recorded 6 / 6 / 6 list requests. No per-task action requests appeared.

## Native Windows runs

Each pair used a fresh data folder and WebView2 profile, then relaunched with the same profile. The Windows file cache was retained. Startup times include launching the process and, for text entry, navigating to chat. A separate probe checked both services every 200 ms. Palette timings start at the first Ctrl+K event in the WebView. Closing includes external checks. The table lists raw milliseconds for all three runs.

| Windows x64 | Baseline | Optimized |
| --- | ---: | ---: |
| Fresh · First contentful paint | 825 / 769 / 795 | 804 / 567 / 795 |
| Fresh · Archive revealed | 1357 / 1296 / 1306 | 1109 / 1095 / 1082 |
| Fresh · Chinese input accepted | 1416 / 1349 / 1361 | 1237 / 1209 / 1193 |
| Fresh · Workspaces and CodeLens ready | 2221 / 2117 / 2322 | 2181 / 2167 / 2050 |
| Fresh · First shortcut to mount | 82.6 / 94.3 / 83 | 66.2 / 70.5 / 69.6 |
| Fresh · First shortcut to next rAF after mount | 105.2 / 123.5 / 110.1 | 94.7 / 100.7 / 98.9 |
| Fresh · First shortcut to search focus | 81.2 / 92.1 / 81.6 | 64.9 / 69.3 / 68.4 |
| Fresh · Escape to restored focus and scroll | 20 / 24 / 21 | 71 / 14 / 13 |
| Reused · First contentful paint | 572 / 718 / 586 | 727 / 748 / 722 |
| Reused · Archive revealed | 1320 / 1280 / 1340 | 965 / 1143 / 957 |
| Reused · Chinese input accepted | 1369 / 1330 / 1392 | 1087 / 1195 / 1079 |
| Reused · Workspaces and CodeLens ready | 2063 / 2027 / 2102 | 1959 / 2054 / 2038 |
| Reused · First shortcut to mount | 24.6 / 25.5 / 29.4 | 85.3 / 21.1 / 20.5 |
| Reused · First shortcut to next rAF after mount | 24.9 / 26.4 / 29.6 | 85.7 / 21.4 / 20.9 |
| Reused · First shortcut to search focus | 22.6 / 23.9 / 27.3 | 83.5 / 18.8 / 19.1 |
| Reused · Escape to restored focus and scroll | 19 / 18 / 20 | 16 / 12 / 13 |

An intermediate build with language selection, before idle palette loading and workbench render isolation, reached search focus after 85.5 / 81.1 / 81.1 ms on fresh profiles. The palette still takes more than one frame to open on a fresh profile. One reused profile also took 83.5 ms to focus. Focus events can precede the DOM observer callback, so both are reported.

An additional series alternated new and old builds in the order new, old, old, new, new, old with a fresh and a reused profile in each pair. Opening chat on the first ready frame yielded 1516 / 1378 / 1352 ms before and 1265 / 1239 / 1195 ms on fresh profiles and 1414 / 1330 / 1354 ms before and 1183 / 1187 / 1133 ms on reused profiles. Pooling these with the table gives six samples per build for each condition. Median text entry fell from 1369.5 to 1223 ms on a fresh profile and from 1361.5 to 1158 ms on a reused profile. Median time to reach search focus changed from 81.4 to 69.0 ms and from 23.6 to 19.0 ms, respectively. The service probe samples every 200 ms, so small differences cannot establish faster service startup.

The original locator used backoff intervals of up to 500 ms. Across six pairs with that method the median time to enter text changed from 1743 to 1852.5 ms for fresh profiles and from 1823.5 to 1178 ms for reused profiles. The resource timeline showed the lazy 3D module already loaded for some delayed actions. All twelve actions in the interleaved per-frame check preceded that module. Entering a chat during 3D initialization can still cost extra time.

In a separate stress sample with concurrent compilation and software rendering, text entry succeeded at 2045 ms, while workspaces and CodeLens were both ready at 11414 ms. The in-page shortcut took 67.8 ms to reach search focus. The automation driver took 1099 ms to observe the open palette. The idle comparisons exclude this load. A single 150% WebView2 layout check measured text entry at 1457 / 1176 ms in a WebView2 window measuring 854 × 534 CSS pixels.

### Processes and background work

These samples cover the Windows desktop, WebView2, Go, Python and other descendants of one isolated instance. CPU seconds represent changes in cumulative process CPU time. Summed working sets can double-count shared pages, and an exiting process can affect totals. These two long runs compare the baseline with an **intermediate optimization build** before language selection and native minimize notifications. The probe cycled the palette and typed Chinese every five seconds, switched between Tasks and Chat every fifth cycle and took a sample every tenth cycle, for 12 mixed-use samples per build.

| Measurement | Baseline | Intermediate |
| --- | ---: | ---: |
| Foreground idle CPU seconds / wall seconds | 0.125 / 10.57 | 0.125 / 11.23 |
| First mixed action to settling sample, seconds | 606.4 | 607.4 |
| Highest sampled mixed working set, MiB | 736.9 | 740.6 |
| Final idle working set, MiB | 625.8 | 624.2 |
| Final handles / threads | 4155 / 237 | 4080 / 238 |
| Final idle CPU seconds / wall seconds | 0.156 / 10.69 | 0.172 / 10.71 |

The working set fell back after the mixed run. Handle counts ended above the opening readings in both versions. A single pass cannot rule out long-term growth. Twenty additional process GPU engine samples during optimization recorded a 3D mean of 1.45% and a maximum of 19%. No comparable baseline GPU series was collected.

WebView2 sometimes kept `document.hidden` false with the Windows host minimized. The native window signal let the page detect all three minimize and restore cycles. Over roughly 15.5 seconds per cycle the baseline CPU deltas were 0.250 / 0.188 / 0.375 seconds. Optimized readings were 0.188 / 0.250 / 0.234 seconds. This variation precludes a reliable energy-saving estimate.

A separate native research task used two loopback model endpoints. After the user action, the research endpoint held its reply while the window was minimized. Once settled, the baseline issued five detail reads, five event reads, one list query and two health or service checks in 7.15 seconds. The optimized build issued zero of these requests in 7.79 seconds. Process-tree CPU time increased by 0.219 and 0.063 seconds respectively. When the endpoint resumed, both runs reached the final summary while minimized. On restore the new version refreshed status, the list and incremental events. The original chat received one final answer with no resubmission. This was one run per build after a 200 MiB attachment test, with concurrent compilation and browser tests. The counts show that observation paused. Real inference costs depend on the model.

A second packaged run with the native window signal mixed ten minutes of typing and panels with five minimize and restore cycles. After each restore and a 15-second rest the process tree held 4233 / 4221 / 4201 / 4200 / 4198 handles. The final one-minute rest ended at 4188 handles and 707.4 MiB versus 3950 handles and 683.1 MiB at initial idle. We saw a step up at the first minimize but no sustained growth over subsequent cycles.

Additional native checks covered denial before grants, isolated draft edits, unchanged files during approval, explicit rejection, backend crash recovery and shutdown of Go and CodeLens children. The small pinned GGUF used by CI verified real CPU inference, registration, streaming and runtime shutdown separately.

## Reproduce the checks

Install the pinned tools and Chromium as described in the [build guide](README.en.md#build). Run these commands at the repository root. The full regression uses the development server. The performance replay uses a production build.

```powershell
pwsh -NoProfile -File scripts/test.ps1 -Browser -Rust
node --test scripts/agent-observer-regression.mjs
node scripts/profile-chat.cjs
npm --prefix frontend run build
npm --prefix frontend run preview -- --host 127.0.0.1 --port 4173 --strictPort
```

In another terminal, start at the same repository root. Browser tests use isolated contexts. For native tests, point the scripts to the folder containing the single extracted `Noosphere.exe`. Close other instances first. The probe runs three fresh and reused pairs and a 150% check. The optional `--soak` adds ten minutes of mixed use followed by idle and minimized-window sampling. Keep logs local.

```powershell
$env:QA_URL = 'http://127.0.0.1:4173/'
$env:QA_BROWSER = 'chromium'
$env:QA_PERF = '1'
node frontend/tests/language-ui.cjs
node frontend/tests/interaction-replay.cjs
node frontend/tests/collaboration-ui.cjs
$env:QA_ARCHIVE_BENCHMARK = '1'
node frontend/tests/notebook-archive.cjs
Remove-Item Env:QA_ARCHIVE_BENCHMARK, Env:QA_PERF, Env:QA_URL, Env:QA_BROWSER
node scripts/measure-desktop.cjs .\Noosphere --soak
node scripts/verify-desktop.cjs .\Noosphere
```

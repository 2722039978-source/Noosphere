# Desktop release verification

[简体中文](CROSS_PLATFORM_ACCEPTANCE.md) · **English**

## 1.4.0 · Collaboration and responsiveness

[Measurements and replay instructions](PERFORMANCE_1.4.en.md) · [Permissions and recovery](AGENT_DELIVERY.en.md) · [Delivery runs](https://github.com/2722039978-source/Noosphere/actions/workflows/ci.yml)

Use `git push` on main for everyday changes. To release from a clean main checkout, run `node scripts/desktop.mjs release`. It reads VERSION and pushes the commit and tag atomically. Existing tags stay in place. Direct version tag pushes also work. The command returns after the push. Publication follows remote verification.

| Check | Previous path | Current path |
| --- | --- | --- |
| Chromium | Blocked Windows startup | Runs in parallel and gates aggregation and release |
| Windows installer, upgrade and ZIP | Repeated for each ref and rebuilt the UI during testing | Retains both test paths and checks the packaged frontend hash |
| Linux and both Mac architectures | Staged runtimes twice | Verifies and reuses tested inputs within one job. Signing remains manual |
| Publication | Rebuilt, uploaded and downloaded an aggregate | Reuses verified jobs by commit and publishes a complete checked draft |

One producer at a time per commit and target. Only successful jobs and upload steps from this repository's main or matching tag pushes under the same workflow are eligible. The Git tree pins tools, locks, upgrade fixtures and tests. Missing or expired packages require only their own platform. Rerun failed jobs on the original run. Conflicting release assets block publication. The 2–5 minute warm release is a target. See Actions summaries for measured times.

Local test records in `test/cache/checks/` can match across commits with identical inputs. Use `scripts/test.ps1 -Fresh` or `NOOSPHERE_FRESH=1` to repeat. Live installation and explicit package tests always run. In the absence of a custom hook, setup installs an advisory pre-push source check. It never runs tests. Local records stay private and cannot authorize a remote release.

The Windows x64 installer and Linux x64 deb upgrade tests start from v1.3.0. Both validate the previous download against the published SHA-256. Main builds all four targets. Version tags publish Windows x64 and Linux x64 packages. Intel and Apple Silicon macOS preview builds provide native test coverage.

On Linux, `SIGTERM` first requests a normal window close so chat can save and services can shut down. Checks for the current build require exit code 0 and separately confirm a forced exit by `SIGKILL`. In both cases, all owned descendants including WebKit, the backend and CodeLens must exit within 15 seconds of the host.

## 1.3.0 · Project archive, startup and upgrades

[Packages and checksums](https://github.com/2722039978-source/Noosphere/releases/tag/v1.3.0) · [Tagged builds](https://github.com/2722039978-source/Noosphere/actions/workflows/ci.yml?query=branch%3Av1.3.0) · [Release notes](CHANGELOG.md)

| Platform | Packages | Upgrade path |
| --- | --- | --- |
| Windows x64 | Installer and portable ZIP | Install over v1.2.0, start, uninstall and reinstall |
| Linux x64 | deb and AppImage | Upgrade the v1.2.0 deb on Ubuntu 22.04 and launch under X11 |

Upgrade tests use isolated examples. [Back up your data](README.en.md#update-back-up-and-restore) first. Extract portable packages to new folders with all included resources. macOS previews are verified separately.

Linux native checks launch from an isolated folder, wait for Go and CodeLens, and confirm that the backend serves workspace and model requests. Wayland checks require a real window and rendered content. Both graceful and forced termination must clear owned child processes within 15 seconds. Windows also tests backend crash recovery and normal window closure.

Compare downloads against `SHA256SUMS.txt` from the same release. On Windows use `Get-FileHash .\filename -Algorithm SHA256`. On Linux use `sha256sum filename`. Compare the source revision in the build manifest with the tag.

### Historical archive benchmark

The v1.3.0 comparison used production builds on one Windows computer, Chromium with SwiftShader, 1440 × 930, automatic quality, three projects and 40 tasks per project with one pending approval each. The baseline was a development build with the new 3D archive already present.

| Observation | Earlier build | v1.3.0 |
| --- | ---: | ---: |
| Task list requests | 12 | 6 |
| Per-task action queries | 240 | 0 |
| Draw calls with a stationary pointer | 6,052 | 0 |
| Correct project approval indicators | 3 | 3 |

Move the pointer over the canvas, wait 4.2 seconds after readiness and count WebGL submissions over the next four seconds. Count list and action requests from entry. Verify movement wakes the scene and arrow keys and Enter open a project. [Archive regression](frontend/tests/notebook-archive.cjs)

Software renderers use transparent materials and environment reflections, skipping an extra full-scene refraction pass. High quality on hardware retains full-resolution refraction and shadows. First load, shader compilation, indexing and inference may still use significant resources. See the separate 1.4.0 measurements above for the current comparison.

## 1.0.1 · Open model library

The original [Windows PR job](https://github.com/2722039978-source/Noosphere/actions/runs/45861263617/job/140052595162) reached a 45-second WebView2 connection timeout while backend startup took about 54 seconds. The probe now uses a WebView-assigned port from a private profile, verifies the local WebSocket, checks for early exit and logs elapsed time. Startup has a 120-second upper bound. Page readiness and IPC checks follow separately.

Three Unix jobs failed the original CustomLlama platform assertion. The library uses native pickers, architecture-specific runtimes and Unix child management on [Linux x64](https://github.com/2722039978-source/Noosphere/actions/runs/45861263617/job/140052595018), [macOS x64](https://github.com/2722039978-source/Noosphere/actions/runs/45861263617/job/140052594386) and [macOS ARM64](https://github.com/2722039978-source/Noosphere/actions/runs/45861263617/job/140052594974). Fixed official portable models remain Windows x64 only. Check runtime installation, model loading and accelerator support independently.

The [delivery matrix](.github/workflows/ci.yml) covers four targets. Browser fixtures exercise batch import, authorization, exact switching, streaming, attachment capability checks and record removal. Verify drivers, quantization, memory pressure and model quality with actual weights on the intended host. [Model guide](MODEL_GUIDE.en.md)

### Historical Windows measurements

An Intel Arc A580 reporting 8098 MiB ran SmolLM2-135M-Instruct Q4_K_M with b12815 on Vulkan and SYCL. Both reported 31/31 layers offloaded, generated content, emitted a stream terminator and released the port. SYCL’s first cold warmup exceeded 120 seconds and passed on retry. A CPU test covered native import, runtime installation, port ownership and Go streaming. SmolVLM-256M Q8_0 with the official Q8_0 projector identified a 128 × 128 red PNG. Recheck different drivers and models separately.

## 1.0.0 · Native release evidence

[Stable release](https://github.com/2722039978-source/Noosphere/releases/tag/v1.0.0)

| Platform | Verification |
| --- | --- |
| Windows x64 | [NSIS and ZIP](https://github.com/2722039978-source/Noosphere/actions/runs/45232545703/job/137895851301) covered upgrade from v0.9.0, uninstall, reinstall, WebView2, Unicode paths and OpenVINO CPU chat. Previous data verified chat bindings, workspaces, rules, tasks, attachments and isolated restore. [HTTPS integration](https://github.com/2722039978-source/Noosphere/actions/runs/45245263553) |
| Linux x64 | [Ubuntu verification](https://github.com/2722039978-source/Noosphere/actions/runs/45232545703/job/137895851881) covered v0.9.0 deb upgrade, Secret Service persistence, X11 offline startup and Wayland-only Weston windows. AppImage used extract-and-run. FUSE launch also requires host graphics libraries. [HTTPS integration](https://github.com/2722039978-source/Noosphere/actions/runs/45244554470/job/137937772601) |

Project tests covered binding, one-time approval, conflicting edits, cancellation and restart. Tool calls and model connections have separate evidence. Tests use the current user’s permissions.

### Provenance

The two targets came from [564ad1f](https://github.com/2722039978-source/Noosphere/commit/564ad1f93549b0a05d4cdfa6f19e5bbddfd6d5a0). The tag points to its [child commit](https://github.com/2722039978-source/Noosphere/commit/8a1ea43d2d3de77e0d0d94f0c0f39a84b5de5a3e). Both share tree `47eed7d21151c407605f617585ca5e73eb7c3ebf`. Each target retains its original build information. [Checksums for packages and manifests](https://github.com/2722039978-source/Noosphere/releases/download/v1.0.0/SHA256SUMS.txt)

## Build dependencies

Windows uses PowerShell 7, Visual Studio C++ desktop tools and WebView2. Ubuntu 22.04 requires GTK 3, `libwebkit2gtk-4.1-dev`, `libappindicator3-dev`, `librsvg2-dev`, `libxdo-dev`, `libfuse2`, `patchelf` and `xz-utils`. [Build commands](README.en.md#build)

## Older records

[v1.0.0-rc.2](https://github.com/2722039978-source/Noosphere/releases/tag/v1.0.0-rc.2) · [Archived verification](https://github.com/2722039978-source/Noosphere/blob/4f9380b638873f66732212f83e12ff0d3e3a0f4d/CROSS_PLATFORM_ACCEPTANCE.md) · [v0.9.0](https://github.com/2722039978-source/Noosphere/releases/tag/v0.9.0)

// Production build + desktop IPC fixtures. No model downloads or user data.
const { chromium } = require("playwright");
const { createContext, errors } = require("./ui-regression.cjs");
const { createServer } = require("node:http");
const fs = require("node:fs/promises"),
  path = require("node:path"),
  assert = require("node:assert/strict");
const root = path.resolve(__dirname, "../dist");
const csp = Object.entries(
  require("../../desktop/src-tauri/tauri.conf.json").app.security.csp,
)
  .map(([k, v]) => k + " " + v)
  .join("; ");
const types = {
  ".js": "application/javascript",
  ".css": "text/css",
  ".html": "text/html",
  ".woff2": "font/woff2",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".glb": "model/gltf-binary",
};
const server = createServer(async (req, res) => {
  try {
    const name = decodeURIComponent(
        new URL(req.url, "http://localhost").pathname,
      ),
      file = path.resolve(root, "." + (name === "/" ? "/index.html" : name));
    if (!file.startsWith(root + path.sep)) throw Error("invalid path");
    const body = await fs.readFile(file);
    res.writeHead(200, {
      "Content-Type": types[path.extname(file)] || "application/octet-stream",
      "Content-Security-Policy": csp,
    });
    res.end(body);
  } catch {
    res.writeHead(404);
    res.end();
  }
});
(async () => {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = "http://127.0.0.1:" + server.address().port + "/#";
  const browser = await chromium.launch({
    channel: process.env.QA_BROWSER || "chromium",
  });
  const out =
    process.env.QA_OUTPUT || path.resolve(__dirname, "../../.local/qa/glass");
  const routes = [
    "/chat",
    "/model-hub",
    "/model-hub/config",
    "/model-lab",
    "/model-lab/datasets",
    "/model-check",
    "/evaluation-reports",
    "/release-center",
    "/release-center/fixture",
    "/evaluation-reports/fixture",
    "/codelens",
    "/nebula",
    "/devops",
    "/settings",
    "/home",
  ];
  let checks = 0;
  const violations = [];
  try {
    await fs.mkdir(out, { recursive: true });
    for (const [width, height] of [
      [1448, 900],
      [1280, 800],
      [900, 600],
      [390, 844],
    ])
      for (const theme of ["light", "dark"]) {
        const context = await createContext(
          browser,
          { width, height },
          true,
          "no-preference",
          "windows",
        );
        await context.addInitScript((theme) => {
          if (location.protocol !== "http:") return;
          localStorage.setItem("noosphere-theme", theme);
          localStorage.setItem(
            "noosphere-experience-v1",
            JSON.stringify({ boot: false, graphics: "off" }),
          );
          window.__violations = [];
          document.addEventListener("securitypolicyviolation", (e) =>
            window.__violations.push(e.violatedDirective + " " + e.blockedURI),
          );
        }, theme);
        await context.addInitScript(() => {
          const invoke = window.__TAURI_INTERNALS__.invoke;
          window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
            if (cmd !== "model_engineering") return invoke(cmd, args);
            const op = args.request.operation;
            if (op === "environment")
              return {
                environment: { os: "windows", arch: "amd64", vram: {} },
                preflight: { available: true },
              };
            if (op.startsWith("list_"))
              return { [op.slice(5)]: [], next_cursor: "" };
            throw new Error("验收夹具未配置该资源");
          };
        });
        const page = await context.newPage();
        for (const route of routes) {
          await page.goto(base.replace("/#", "/?case=" + checks + "#") + route);
          await page
            .locator(
              route === "/home" ? ".ns-archive-app" : "#workspace-main h1",
            )
            .first()
            .waitFor({ state: "attached", timeout: 6000 })
            .catch(async (e) => {
              throw Error(
                route +
                  " " +
                  width +
                  " " +
                  theme +
                  " " +
                  (await page.locator("body").innerText()).slice(-500) +
                  " " +
                  errors.slice(-2).join(" "),
                { cause: e },
              );
            });
          await page.evaluate(() => document.fonts.ready);
          if (route === "/chat") {
            await page.getByRole("textbox", { name: "输入问题" }).waitFor();
            await page.waitForFunction(
              () =>
                getComputedStyle(document.querySelector("#workspace-main"))
                  .backgroundColor === "rgba(0, 0, 0, 0)",
            );
          }
          const info = await page.evaluate(() => ({
            overflow: document.documentElement.scrollWidth > innerWidth + 1,
            canvas: document.querySelectorAll("canvas").length,
            csp: window.__violations,
            nav: document.querySelectorAll('nav[aria-label="主导航"] a').length,
          }));
          assert.equal(info.overflow, false, route + " " + width + "px");
          assert.equal(info.canvas, 0, route);
          if (route !== "/home") assert.equal(info.nav, 7, route);
          violations.push(...info.csp);
          if (
            route === "/chat" ||
            (route === "/model-hub/config" && width === 1448)
          )
            await page.screenshot({
              path: path.join(
                out,
                theme + "-" + width + "-" + route.replaceAll("/", "_") + ".png",
              ),
            });
          checks++;
        }
        await page.goto(base + "/settings");
        for (const mode of ["rich", "subtle", "solid"]) {
          await page.locator("#glass-mode").selectOption(mode);
          assert.equal(
            await page.locator("html").getAttribute("data-glass"),
            mode,
          );
          if (mode === "solid")
            assert.equal(
              await page
                .locator(".orb-a")
                .evaluate((el) => getComputedStyle(el).animationName),
              "none",
            );
        }
        await page.locator("#glass-mode").selectOption("rich");
        await page.emulateMedia({ reducedMotion: "reduce" });
        assert.equal(
          await page
            .locator(".orb-a")
            .evaluate((el) => getComputedStyle(el).animationName),
          "none",
        );
        await context.close();
      }
    assert.deepEqual([...new Set(violations)], []);
    assert.deepEqual([...new Set(errors)], []);
    console.log(
      "PASS " +
        checks +
        " route/viewport/theme combinations, production CSP, navigation, overflow, static business pages and material preferences",
    );
  } finally {
    await browser.close();
    server.close();
  }
})().catch((e) => {
  console.error(e);
  server.close();
  process.exitCode = 1;
});

const { chromium } = require("playwright");
const { createContext, errors } = require("./ui-regression.cjs");
const assert = require("node:assert/strict");
const url = process.env.QA_URL || "http://127.0.0.1:1420/";
(async () => {
  const browser = await chromium.launch({
    channel: process.env.QA_BROWSER || "chromium",
  });
  try {
    const ctx = await createContext(
      browser,
      { width: 1280, height: 800 },
      true,
      "no-preference",
      "windows",
    );
    const page = await ctx.newPage();
    await page.addInitScript(() => {
      const invoke = window.__TAURI_INTERNALS__.invoke;
      window.__TAURI_INTERNALS__.invoke = async (cmd, args) =>
        cmd === "check_health"
          ? {
              status: "ok",
              modules: {
                nebula: { name: "记忆", state: "error", error: "索引待恢复" },
              },
            }
          : invoke(cmd, args);
    });
    await page.goto(url + "#/chat");
    await page.getByText("部分服务异常", { exact: true }).click();
    await page.getByText("记忆 · 索引待恢复").waitFor();
    await page.getByText("后端在线", { exact: true }).waitFor();
    await page.keyboard.press("Control+k");
    const input = page.getByRole("combobox", { name: "搜索命令和会话" });
    await input.fill("设置");
    await input.press("Enter");
    await page.waitForURL("**/#/settings");
    await page.locator("#theme-mode").selectOption("system");
    await page.emulateMedia({ colorScheme: "dark" });
    await page.waitForFunction(() =>
      document.documentElement.classList.contains("dark"),
    );
    await page.locator("#glass-mode").selectOption("subtle");
    await page.locator("#motion-mode").selectOption("off");
    assert.equal(
      await page
        .locator(".orb-a")
        .evaluate((el) => getComputedStyle(el).animationName),
      "none",
    );
    await page.reload();
    assert.equal(await page.locator("#glass-mode").inputValue(), "subtle");
    assert.equal(await page.locator("#motion-mode").inputValue(), "off");
    await page.keyboard.press("Control+n");
    await page.waitForURL("**/#/chat");
    await page.keyboard.press("Control+k");
    await input.fill("切换明暗主题");
    await input.press("Enter");
    await page.waitForFunction(() =>
      document.documentElement.classList.contains("light"),
    );
    const nav = page.getByRole("navigation", { name: "主导航" });
    await nav.getByRole("link", { name: "模型", exact: true }).click();
    const backdrop = await page
      .locator("[data-model-archive-backdrop]")
      .elementHandle();
    await nav.getByRole("link", { name: "测评", exact: true }).click();
    assert.ok(
      await backdrop.evaluate(
        (el) =>
          el.isConnected &&
          document.querySelectorAll("[data-model-archive-backdrop]").length ===
            1 &&
          el.dataset.renderer === "static-image" &&
          !!el.querySelector(
            'img[data-model-archive-image][src="/assets/model-archive-background.webp"]',
          ),
      ),
    );
    assert.equal(
      await page
        .locator(".ns-workspace-signal span")
        .evaluate((el) => getComputedStyle(el).animationName),
      "none",
    );
    assert.deepEqual(errors, []);
    await ctx.close();
    console.log(
      "PASS degraded health badge, keyboard commands, live system theme, preferences after reload and retained model backdrop",
    );
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

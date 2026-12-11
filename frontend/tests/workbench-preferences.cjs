const { chromium } = require("playwright");
const { createContext, errors } = require("./ui-regression.cjs");
const assert = require("node:assert/strict");
const url = process.env.QA_URL || "http://127.0.0.1:1420/";

async function assertDark(page) {
  await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
  assert.deepEqual(
    await page.locator("html").evaluate(root => ({
      dark: root.classList.contains("dark"),
      scheme: getComputedStyle(root).colorScheme,
    })),
    { dark: true, scheme: "dark" },
  );
}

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
      localStorage.setItem("noosphere-theme", "system");
      const invoke = window.__TAURI_INTERNALS__.invoke;
      window.__TAURI_INTERNALS__.invoke = async (cmd, args) =>
        cmd === "check_health" && !sessionStorage.getItem("qa-health-recovered")
          ? {
              status: "ok",
              degraded: true,
              failed_modules: ["记忆"],
              modules: {
                nebula: { name: "记忆", state: "error", error: "索引待恢复" },
              },
            }
          : invoke(cmd, args);
    });
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto(url + "#/chat");
    await page.locator("[data-startup-curtain]").waitFor({ state: "detached" });
    await page.getByRole("status").filter({ hasText: "部分服务暂不可用 · 记忆" }).waitFor();
    await assertDark(page);
    await page.keyboard.press("Control+k");
    const input = page.getByRole("combobox", { name: "搜索命令和项目内容" });
    await input.fill("设置");
    await input.press("Enter");
    await page.waitForURL("**/#/settings");
    const graphics = page.getByLabel("三维画质", { exact: true });
    await graphics.selectOption("off");
    assert.equal(await page.locator("#theme-mode").count(), 0);
    await page.emulateMedia({ colorScheme: "dark" });
    await assertDark(page);
    await page.evaluate(() => sessionStorage.setItem("qa-health-recovered", "1"));
    await page.reload();
    await page.locator("[data-startup-curtain]").waitFor({ state: "detached" });
    await page.getByText("后端在线", { exact: true }).waitFor({ state: "attached" });
    assert.equal(await graphics.inputValue(), "off");
    await page.keyboard.press("Control+k");
    await input.fill("切换明暗主题");
    await page.getByText("没有找到匹配项。", { exact: true }).waitFor();
    assert.equal(await page.getByRole("option").count(), 0);
    await input.press("Escape");
    await page.keyboard.press("Control+k");
    await input.fill("新对话");
    await input.press("Enter");
    await page.waitForURL("**/#/chat");
    await page.getByRole("textbox", { name: "输入问题", exact: true }).waitFor();
    await page.keyboard.press("Control+Shift+O");
    await page.waitForURL("**/#/home");
    const wall = page.locator('[data-project-wall][data-state="fallback"]');
    await wall.locator('[data-archive-fallback="dark"]').waitFor();
    assert.equal(await wall.locator("canvas").count(), 0);
    await assertDark(page);
    assert.deepEqual(errors, []);
    await ctx.close();
    console.log(
      "PASS degraded service recovery, keyboard commands, fixed dark theme and persisted static archive preference",
    );
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

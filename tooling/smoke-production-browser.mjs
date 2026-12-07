import assert from "node:assert/strict";
import { chromium } from "playwright";

const [origin, variant] = process.argv.slice(2);
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));

  async function checkHealth(navigate) {
    const liveness = page.waitForResponse(
      (response) => response.url() === `${origin}/api/health/live`,
      { timeout: 10000 },
    );
    const document = await navigate();
    assert.equal(document.status(), 200);
    assert.equal(document.headers()["cache-control"], "no-store");
    assert.equal((await liveness).status(), 200);
    await page.getByText("API is responding. Status: ok.").waitFor();
  }

  await checkHealth(() => page.goto(`${origin}/health`));
  await checkHealth(() => page.reload());

  if (variant === "full") {
    const tasks = page.waitForResponse(
      (response) => response.url().startsWith(`${origin}/api/tasks?`),
      { timeout: 10000 },
    );
    await page.goto(`${origin}/tasks`);
    await page.getByRole("heading", { name: "Tasks", exact: true }).waitFor();
    assert.equal((await tasks).status(), 200);
    await page.getByText("Production smoke task", { exact: true }).waitFor();
  } else {
    await page.goto(`${origin}/tasks`);
    await page.getByRole("heading", { name: "Page not found" }).waitFor();
    assert.equal(await page.getByRole("link", { name: "Tasks" }).count(), 0);
  }

  assert.deepEqual(errors, []);
  console.log(`Chromium ${browser.version()} passed for ${variant}`);
} finally {
  await browser.close();
}

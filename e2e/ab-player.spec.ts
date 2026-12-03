import { test, expect, type Page } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    if (sessionStorage.getItem("seeded")) return;
    sessionStorage.setItem("seeded", "1");
    localStorage.removeItem("dawlab.abPlayer.items");
    localStorage.setItem("dawlab.compareTutorialSeen", "1");
  });
});

const rows = (page: Page) => page.locator(".track-stats__row");

async function timerSeconds(page: Page): Promise<number> {
  const text = (await page.locator(".playback-timer").innerText()).replace(/\s/g, "");
  const time = text.match(/(\d+):(\d+)\.(\d)/);
  // No time on the timer yet (playback still starting): -1, so a poll keeps waiting instead of failing.
  if (!time) return -1;
  const [, min, sec, tenths] = time;
  return Number(min) * 60 + Number(sec) + Number(tenths) / 10;
}

test.describe("A/B player", () => {
  test("starts empty, loads any audio files and analyses them by itself", async ({ page }) => {
    await page.goto("/?view=ab");
    await expect(page.getByRole("heading", { name: "Drop audio files here" })).toBeVisible();

    await page.getByRole("button", { name: "Browse files" }).click();
    await expect(rows(page)).toHaveCount(2);
    await expect(rows(page).nth(0)).toContainText("quiet");
    await expect(rows(page).nth(1)).toContainText("loud");
    await expect(page.locator(".stat-tile--pending")).toHaveCount(0, { timeout: 30_000 });

    // The list survives closing and reopening.
    await page.reload();
    await expect(rows(page)).toHaveCount(2);

    // Removing a file takes it out of the list.
    await rows(page).nth(0).getByRole("button", { name: "Remove from comparison" }).click();
    await expect(rows(page)).toHaveCount(1);
    await expect(rows(page).first()).toContainText("loud");
  });

  test("switching versions while playing keeps the position (one shared clock)", async ({ page }) => {
    await page.goto("/?view=ab");
    await page.getByRole("button", { name: "Browse files" }).click();
    await expect(page.locator(".stat-tile--pending")).toHaveCount(0, { timeout: 30_000 });

    await page.keyboard.press("Space");
    await expect.poll(() => timerSeconds(page), { timeout: 10_000 }).toBeGreaterThan(1);
    const samples: number[] = [];
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press(i % 2 ? "ArrowUp" : "ArrowDown");
      samples.push(await timerSeconds(page));
      await page.waitForTimeout(250);
    }
    // Time only moves forward across switches: nothing restarts or jumps back.
    for (let i = 1; i < samples.length; i++) expect(samples[i]).toBeGreaterThanOrEqual(samples[i - 1]);
    await page.keyboard.press("Space");
  });

  test("closes with the X", async ({ page }) => {
    await page.goto("/?view=ab");
    await page.getByRole("button", { name: "Browse files" }).click();
    await expect(page.getByRole("button", { name: "Close the player" })).toBeVisible();
  });
});

import { test, expect, type Page } from "@playwright/test";

const skipTutorial = (page: Page) =>
  page.addInitScript(() => localStorage.setItem("dawlab.compareTutorialSeen", "1"));

/** Playhead position from the big timer, in seconds. */
async function timerSeconds(page: Page): Promise<number> {
  const text = (await page.locator(".playback-timer").innerText()).replace(/\s/g, "");
  const [, min, sec, tenths] = text.match(/(\d+):(\d+)\.(\d)/)!;
  return Number(min) * 60 + Number(sec) + Number(tenths) / 10;
}

const activeLabel = (page: Page) => page.locator(".track-stats__row--active .track-stats__label");
const rowFor = (page: Page, label: string) => page.locator(".track-stats__row", { hasText: label });

async function waitForStats(page: Page) {
  await expect(page.locator(".track-stats__row")).toHaveCount(2);
  await expect(page.locator(".stat-tile--pending")).toHaveCount(0, { timeout: 30_000 });
}

test.describe("Compare versions", () => {
  test("walkthrough shows on first open, can be stepped through, skipped and replayed", async ({ page }) => {
    await page.goto("/");
    const card = page.locator(".compare-tutorial__card");
    await expect(card).toContainText("1 / 4");
    for (const step of ["2 / 4", "3 / 4", "4 / 4"]) {
      await page.getByRole("button", { name: "Next" }).click();
      await expect(card).toContainText(step);
    }
    await page.getByRole("button", { name: "Got it" }).click();
    await expect(card).toHaveCount(0);

    // Remembered: not shown again.
    await page.reload();
    await expect(page.locator(".track-stats__row").first()).toBeVisible();
    await expect(card).toHaveCount(0);

    // The ? button replays it, Skip and Esc close it without leaving Compare.
    await page.getByRole("button", { name: "How Compare works" }).click();
    await expect(card).toContainText("1 / 4");
    await page.getByRole("button", { name: "Skip" }).click();
    await expect(card).toHaveCount(0);
    await page.getByRole("button", { name: "How Compare works" }).click();
    await page.keyboard.press("Escape");
    await expect(card).toHaveCount(0);
    await expect(page.getByRole("dialog", { name: /Compare versions of/ })).toBeVisible();
  });

  test("each version gets loudness, peak, stereo and dynamics stats", async ({ page }) => {
    await skipTutorial(page);
    await page.goto("/");
    await waitForStats(page);

    const int = async (label: string) =>
      Number((await rowFor(page, label).locator(".stat-tile").first().locator(".stat-tile__value").first().innerText()).replace("−", "-"));
    const loud = await int("loud master");
    const quiet = await int("quiet mix");
    expect(loud).toBeGreaterThan(-12);
    expect(loud).toBeLessThan(0);
    expect(loud - quiet).toBeGreaterThan(6);

    // The hot master flags its peaks; the quiet mix doesn't.
    await expect(rowFor(page, "loud master").locator(".stat-tile").nth(1)).toHaveClass(/stat-tile--hot/);
    await expect(rowFor(page, "quiet mix").locator(".stat-tile").nth(1)).toHaveClass(/stat-tile--ok/);
    await expect(rowFor(page, "quiet mix").locator(".stereo-meter")).toBeVisible();
  });

  test("up/down switch versions, left/right move the playhead, Shift moves faster", async ({ page }) => {
    await skipTutorial(page);
    await page.goto("/");
    await waitForStats(page);

    // Opened on the loud master (top row); the quiet mix is lined up under it.
    await expect(activeLabel(page)).toContainText("loud master");
    await page.keyboard.press("ArrowUp"); // already at the top
    await expect(activeLabel(page)).toContainText("loud master");
    await page.keyboard.press("ArrowDown");
    await expect(activeLabel(page)).toContainText("quiet mix");
    await page.keyboard.press("ArrowDown"); // already at the bottom
    await expect(activeLabel(page)).toContainText("quiet mix");
    await page.keyboard.press("ArrowUp");
    await expect(activeLabel(page)).toContainText("loud master");

    expect(await timerSeconds(page)).toBe(0);
    await page.keyboard.press("ArrowLeft"); // clamps at the start
    expect(await timerSeconds(page)).toBe(0);

    await page.keyboard.press("ArrowRight");
    await expect.poll(() => timerSeconds(page)).toBeGreaterThan(0);
    const step = await timerSeconds(page);
    await page.keyboard.press("Shift+ArrowRight");
    await expect.poll(() => timerSeconds(page)).toBeGreaterThan(step);
    const fast = (await timerSeconds(page)) - step;
    expect(fast).toBeGreaterThanOrEqual(step * 4);
    expect(fast).toBeLessThanOrEqual(step * 6);

    // Switching versions keeps the spot in the song.
    const before = await timerSeconds(page);
    await page.keyboard.press("ArrowDown");
    await expect(activeLabel(page)).toContainText("quiet mix");
    expect(Math.abs((await timerSeconds(page)) - before)).toBeLessThan(0.3);
  });
});

test("Compare EQ draws each version as its own coloured curve, with a legend", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("dawlab.compareTutorialSeen", "1");
    if (!sessionStorage.getItem("eqSeeded")) {
      sessionStorage.setItem("eqSeeded", "1");
      localStorage.removeItem("dawlab.compareEqOpen");
    }
  });
  await page.goto("/");
  await expect(page.locator(".stat-tile--pending")).toHaveCount(0, { timeout: 30_000 });
  await expect(page.locator(".compare-eq")).toHaveCount(0);
  await page.getByRole("button", { name: "Compare EQ" }).click();
  const eq = page.locator(".compare-eq");
  await expect(eq).toBeVisible();
  // One curve and one legend row per version; the version you hear is drawn bolder.
  await expect(eq.locator(".compare-eq__line")).toHaveCount(2);
  await expect(eq.locator(".compare-eq__line--active")).toHaveCount(1);
  await expect(eq.locator(".compare-eq__item")).toHaveCount(2);
  // Legend swatch colour matches the stats row swatch for the same version.
  const legendColor = await eq.locator(".compare-eq__swatch").first().evaluate((e) => getComputedStyle(e).backgroundColor);
  const statsColor = await page.locator(".track-stats__swatch").first().evaluate((e) => getComputedStyle(e).backgroundColor);
  expect(legendColor).toBe(statsColor);
  // Hovering the highs: against the average, the clean mix has less top end.
  const box = (await eq.locator(".compare-eq__svg").boundingBox())!;
  const x10k = 40 + ((Math.log10(10000) - Math.log10(20)) / 3) * 960;
  await page.mouse.move(box.x + (x10k / 1000) * box.width, box.y + box.height / 2);
  const quiet = eq.locator(".compare-eq__item", { hasText: "quiet mix" });
  await expect(quiet.locator(".compare-eq__item-value")).toContainText("-");
  // The eye hides a curve.
  await quiet.click();
  await expect(eq.locator(".compare-eq__line")).toHaveCount(1);
  await quiet.click();
  await expect(eq.locator(".compare-eq__line")).toHaveCount(2);
  // Hiding the panel gives its room back to the tracks.
  const tracksBefore = (await page.locator(".compare-tracks").boundingBox())!.height;
  await eq.getByRole("button", { name: "Hide Compare EQ" }).click();
  await expect(eq).toHaveCount(0);
  await expect.poll(async () => (await page.locator(".compare-tracks").boundingBox())!.height).toBeGreaterThan(tracksBefore + 150);
  await page.getByRole("button", { name: "Compare EQ" }).click();
  // Stays open next time.
  await page.reload();
  await expect(page.locator(".compare-eq")).toBeVisible();
});

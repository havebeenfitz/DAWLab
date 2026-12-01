import { test, expect } from "@playwright/test";

const clicks = async (page: import("@playwright/test").Page) =>
  JSON.parse(await page.getByTestId("clicks").innerText()) as { player: number; progress: number };

test.describe("History preview player", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/?view=player");
    await expect(page.locator(".preview-dropzone")).toBeVisible();
  });

  test("is big and shows the time", async ({ page }) => {
    const box = (await page.locator(".preview-dropzone").boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(60);
    await expect(page.locator(".player-time")).toHaveText("0:41 / 2:30");
  });

  test("the seek bar's hover zone never covers the player", async ({ page }) => {
    const player = (await page.locator(".preview-dropzone").boundingBox())!;
    const vh = page.viewportSize()!.height;
    // Hover the seek bar so it grows, then check the player's bottom edge everywhere.
    await page.mouse.move(player.x + 10, vh - 2);
    const covered = await page.evaluate(({ y, x0, x1 }) => {
      const hits: string[] = [];
      // Inside the rounded corners.
      for (let x = x0 + 14; x < x1 - 14; x += 20) {
        const el = document.elementFromPoint(x, y);
        if (!el?.closest(".preview-dropzone")) hits.push(`${x}:${el?.tagName}.${el?.className}`);
      }
      return hits;
    }, { y: player.y + player.height - 1, x0: player.x, x1: player.x + player.width });
    expect(covered).toEqual([]);
  });

  test("clicks on the player's lower edge go to the player, clicks at the window edge seek", async ({ page }) => {
    const player = (await page.locator(".preview-dropzone").boundingBox())!;
    const vh = page.viewportSize()!.height;

    // Lower left corner, where the seek bar's glow sits.
    await page.mouse.click(player.x + player.width * 0.17, player.y + player.height - 2);
    await page.mouse.click(player.x + player.width * 0.6, player.y + player.height - 2);
    expect(await clicks(page)).toEqual({ player: 2, progress: 0 });

    await page.mouse.click(player.x + player.width * 0.17, vh - 3);
    expect(await clicks(page)).toEqual({ player: 2, progress: 1 });
  });
});

test("Add to A/B puts the preview in the A/B player", async ({ page }) => {
  await page.addInitScript(() => localStorage.removeItem("dawlab.abPlayer.items"));
  await page.goto("/?view=player");
  await page.getByRole("button", { name: "Add to A/B" }).click();
  await expect(page.getByRole("button", { name: "In A/B" })).toBeVisible();
  const items = await page.evaluate(() => JSON.parse(localStorage.getItem("dawlab.abPlayer.items") ?? "[]"));
  expect(items).toHaveLength(1);
  expect(items[0]).toMatchObject({ kind: "preview", project: "Ghost Trail", commitId: "loud" });
  expect(JSON.parse(await page.getByTestId("clicks").innerText()).player).toBe(0);
});

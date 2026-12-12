import { test, expect, type Page } from "@playwright/test";

const calls = (page: Page, name: "workingCalls" | "commitCalls") =>
  page.evaluate((n) => (window as unknown as Record<string, unknown[][]>)[n], name);

test.describe("I'm working on it", () => {
  test("a checkbox in the project header: on, then off", async ({ page }) => {
    await page.goto("/?view=working");
    const box = page.getByRole("heading").getByRole("checkbox");
    await expect(box).toHaveAttribute("aria-checked", "false");
    await box.click();
    await expect(box).toHaveAttribute("aria-checked", "true");
    await expect(page.getByTestId("tile-Ghost Trail").getByRole("checkbox", { name: "You’re working on it" })).toBeVisible();
    await box.click();
    await expect(box).toHaveAttribute("aria-checked", "false");
    await expect(page.getByTestId("tile-Ghost Trail").getByRole("checkbox", { name: "I’m working on it" })).toHaveCount(1);
    expect(await calls(page, "workingCalls")).toEqual([["Ghost Trail", true], ["Ghost Trail", false]]);
  });

  test("saving keeps it by default, and clears it when Keep working is unchecked", async ({ page }) => {
    await page.goto("/?view=working&claim=mine");
    const keep = page.getByRole("checkbox", { name: "Keep working" });
    await expect(keep).toBeChecked();
    await page.getByLabel("Version message").fill("bridge");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByTestId("saved")).toHaveText("bridge");

    await keep.uncheck();
    await page.getByLabel("Version message").fill("outro");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByTestId("saved")).toHaveText("outro");
    // The checkbox is back on for the next save.
    await expect(keep).toBeChecked();

    const commits = await calls(page, "commitCalls");
    expect(commits.map((c) => [c[1], c[4]])).toEqual([["bridge", { releaseWorking: false }], ["outro", { releaseWorking: true }]]);
  });

  test("someone else's flag: their name everywhere, Save waits, and taking over asks first", async ({ page }) => {
    await page.goto("/?view=working&claim=other");
    const box = page.getByRole("heading").getByRole("checkbox", { name: "Lena is working on it" });
    await expect(box).toHaveAttribute("aria-checked", "false");
    await expect(page.getByRole("button", { name: /Open in/ })).toBeDisabled();
    await expect(page.getByRole("note")).toContainText("Lena is working on it since");
    await page.getByLabel("Version message").fill("bridge");
    await expect(page.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
    await expect(page.getByTestId("tile-Night Drive").getByRole("checkbox", { name: "Lena is working on it" })).toBeVisible();

    await box.click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("Take over from Lena?");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    expect(await calls(page, "workingCalls")).toEqual([]);

    await page.getByRole("button", { name: "Take over to save" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Take over" }).click();
    await expect(page.getByRole("heading").getByRole("checkbox")).toHaveAttribute("aria-checked", "true");
    await expect(page.getByRole("button", { name: "Save", exact: true })).toBeEnabled();
    await expect(page.getByRole("button", { name: /Open in/ })).toBeEnabled();
    expect(await calls(page, "workingCalls")).toEqual([["Ghost Trail", true]]);
  });

  test("a listener sees who is working, and can't change it", async ({ page }) => {
    await page.goto("/?view=working&claim=other&listen=1");
    const box = page.getByRole("heading").getByRole("checkbox", { name: "Lena is working on it" });
    await expect(box).toBeDisabled();
    await page.goto("/?view=working&listen=1");
    // Nobody on it: nothing to show a listener, and no spot to click.
    await expect(page.getByRole("heading").getByRole("checkbox")).toHaveCount(0);
    await expect(page.getByTestId("tile-Snow").getByRole("checkbox")).toHaveCount(0);
  });
});

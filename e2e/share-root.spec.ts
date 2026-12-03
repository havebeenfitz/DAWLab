import { test, expect } from "@playwright/test";

test.describe("Where a shared folder's projects go on this Mac", () => {
  test("sharing starts from where your projects are, and asks when they are in different places", async ({ page }) => {
    await page.goto("/?view=share-new&pick=/Users/max,/Users/max/Documents/Album,/Users/max/Music/Album");
    const where = page.getByRole("region", { name: "Where projects go on this Mac" });
    const folder = where.getByLabel("Folder for projects others add");
    await expect(folder).toHaveValue("~/Music/Logic");
    await expect(where.getByText("Your projects are in different folders. This one holds most of them.", { exact: false })).toBeVisible();

    // The home folder is refused and the folder stays as it was.
    await where.getByRole("button", { name: "Choose…" }).click();
    await expect(where.getByRole("alert")).toHaveText("That’s a whole disk or your home folder. Pick a folder inside it.");
    await expect(folder).toHaveValue("~/Music/Logic");
    // Documents is allowed, with a word about iCloud.
    await where.getByRole("button", { name: "Choose…" }).click();
    await expect(folder).toHaveValue("~/Documents/Album");
    await expect(where.getByText(/iCloud/)).toBeVisible();
    await where.getByRole("button", { name: "Choose…" }).click();
    await expect(folder).toHaveValue("~/Music/Album");
    await expect(where.getByText(/iCloud/)).toHaveCount(0);

    await page.getByRole("button", { name: "Share folder" }).click();
    await expect.poll(() => page.evaluate(() => (window as any).rootCalls)).toEqual([["share", "f1", "/Users/max/Music/Album"]]);
  });

  test("a folder with no projects yet: nothing is suggested, Share waits until you pick a folder", async ({ page }) => {
    await page.goto("/?view=share-new&root=none&pick=/Users/max/Music/Chigura");
    const where = page.getByRole("region", { name: "Where projects go on this Mac" });
    const folder = where.getByLabel("Folder for projects others add");
    await expect(folder).toHaveValue("");
    await expect(folder).toHaveAttribute("placeholder", "Choose a folder");
    await expect(page.getByRole("button", { name: "Share folder" })).toBeDisabled();
    await where.getByRole("button", { name: "Choose…" }).click();
    await expect(folder).toHaveValue("~/Music/Chigura");
    await page.getByRole("button", { name: "Share folder" }).click();
    await expect.poll(() => page.evaluate(() => (window as any).rootCalls)).toEqual([["share", "f1", "/Users/max/Music/Chigura"]]);
  });

  test("a folder shared before: suggests the folder your projects are in, and moves what DAWLab downloaded", async ({ page }) => {
    await page.goto("/?view=share&as=owner&root=legacy");
    const where = page.getByRole("region", { name: "Where projects go on this Mac" });
    await expect(where.getByLabel("Folder for projects others add")).toHaveValue("~/Music/DAWLab/Album");
    const suggestion = where.getByRole("group", { name: "Suggested folder" });
    await expect(suggestion.getByText("Your projects are in ~/Music/Logic/Album")).toBeVisible();
    await expect(suggestion.getByText("Put new projects there too, and move “test” there?", { exact: false })).toBeVisible();

    await suggestion.getByRole("button", { name: "Move there" }).click();
    await expect(where.getByLabel("Folder for projects others add")).toHaveValue("~/Music/Logic/Album");
    await expect(where.getByRole("status")).toHaveText("New projects now go to ~/Music/Logic/Album. Moved “test”.");
    await expect(where.getByRole("group", { name: "Suggested folder" })).toHaveCount(0);
    expect(await page.evaluate(() => (window as any).rootCalls)).toEqual([["set", "f1", "/Users/max/Music/Logic/Album", true]]);
  });

  test("keeping the folder as it is stops the suggestion", async ({ page }) => {
    await page.goto("/?view=share&as=owner&root=legacy");
    const where = page.getByRole("region", { name: "Where projects go on this Mac" });
    await where.getByRole("group", { name: "Suggested folder" }).getByRole("button", { name: "Keep as it is" }).click();
    await expect(where.getByRole("group", { name: "Suggested folder" })).toHaveCount(0);
    await expect(where.getByLabel("Folder for projects others add")).toHaveValue("~/Music/DAWLab/Album");
    expect(await page.evaluate(() => (window as any).rootCalls)).toEqual([["keep", "f1"]]);
  });

  test("changing the folder asks whether to take the downloaded projects along", async ({ page }) => {
    await page.goto("/?view=share&as=owner&root=legacy&pick=/Users/max/Music/Shared/Album");
    const where = page.getByRole("region", { name: "Where projects go on this Mac" });
    await where.getByRole("button", { name: "Change…" }).click();
    const ask = where.getByRole("group", { name: "Move projects" });
    await expect(ask.getByText("Move “test” to ~/Music/Shared/Album too?")).toBeVisible();
    await ask.getByRole("button", { name: "Leave it where it is" }).click();
    await expect(where.getByLabel("Folder for projects others add")).toHaveValue("~/Music/Shared/Album");
    expect(await page.evaluate(() => (window as any).rootCalls)).toEqual([["set", "f1", "/Users/max/Music/Shared/Album", false]]);
    // It can still be brought over later.
    await expect(where.getByRole("group", { name: "Projects elsewhere" }).getByText("“test” is in another folder")).toBeVisible();
  });
});

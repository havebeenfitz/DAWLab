import { test, expect, type Page } from "@playwright/test";

/** A background sync of a shared folder ended with `result`. */
const synced = (page: Page, result: Record<string, unknown>) =>
  page.evaluate((r) => {
    (window as unknown as { emitIpc: (channel: string, payload: unknown) => void }).emitIpc("hub-status", {
      folderId: "f1", state: "synced", result: { pushedVersions: 0, pulledVersions: 0, addedProjects: [], failed: [], ...r },
    });
  }, result);

test.describe("Renames from a sync", () => {
  test("says what was renamed on this Mac", async ({ page }) => {
    await page.goto("/?view=sync");
    const notices = page.getByRole("region", { name: "Notifications" });
    await synced(page, {
      renamedProjects: [{ from: "snow", to: "hannah", folderRenamed: true }],
      renamedFolders: [{ project: "lena", from: "my lena" }],
    });
    await expect(notices.getByText("“snow” is now “hannah”")).toBeVisible();
    await expect(notices.getByText("Its folder on this Mac has the new name too.")).toBeVisible();
    await expect(notices.getByText("Folder renamed to “lena”")).toBeVisible();
  });

  test("a rename waiting for Logic to close is told once, then again when it is done", async ({ page }) => {
    await page.goto("/?view=sync");
    const notices = page.getByRole("region", { name: "Notifications" });
    const waiting = { waitingRenames: [{ from: "snow", to: "hannah", app: "Logic Pro" }] };
    await synced(page, waiting);
    await synced(page, waiting);
    await expect(notices.getByText("“snow” is now “hannah” for everyone")).toHaveCount(1);
    await expect(notices.getByText(/It’s open in Logic Pro\. Close it there/)).toHaveCount(1);
    await synced(page, { renamedProjects: [{ from: "snow", to: "hannah", folderRenamed: true }] });
    await expect(notices.getByText("“snow” is now “hannah”", { exact: true })).toBeVisible();
  });

  test("a deleted folder that came back, or couldn’t", async ({ page }) => {
    await page.goto("/?view=sync");
    const notices = page.getByRole("region", { name: "Notifications" });
    await synced(page, { restoredProjects: ["hannah"], missingFolders: ["lena"] });
    await expect(notices.getByText("“hannah” is back")).toBeVisible();
    await expect(notices.getByText("“lena” can’t come back yet")).toBeVisible();
  });

  test("a project on a drive that isn’t connected is said once, not at every sync", async ({ page }) => {
    await page.goto("/?view=sync");
    const notices = page.getByRole("region", { name: "Notifications" });
    await synced(page, { offlineProjects: ["rain"] });
    await synced(page, { offlineProjects: ["rain"] });
    await expect(notices.getByText("“rain” is on a drive that isn’t connected")).toHaveCount(1);
    await expect(notices.getByText("DAWLab leaves it as it is. Connect the drive, and it syncs again.")).toHaveCount(1);
  });
});

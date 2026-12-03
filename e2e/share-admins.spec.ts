import { test, expect } from "@playwright/test";

test.describe("Shared folder admins", () => {
  test("the owner promotes a collaborator to admin and back", async ({ page }) => {
    await page.goto("/?view=share&as=owner");
    const people = page.getByRole("region", { name: "People" });
    const lena = people.getByLabel("Role of Lena");
    await expect(lena).toHaveValue("edit");
    await expect(lena.locator("option")).toHaveText(["Admin", "Collaborator", "Listener"]);
    await expect(people.getByLabel("Role of Max")).toHaveCount(0);

    await lena.selectOption("admin");
    await expect(lena).toHaveValue("admin");
    await lena.selectOption("edit");
    await expect(lena).toHaveValue("edit");
    expect(await page.evaluate(() => (window as any).roleCalls)).toEqual([["f1", "m2", "admin"], ["f1", "m2", "edit"]]);
    await expect(page.getByRole("button", { name: "Stop sharing" })).toBeVisible();
  });

  test("an admin manages people and invites like the owner, but can't touch the owner or stop sharing", async ({ page }) => {
    await page.goto("/?view=share&as=admin");
    await expect(page.getByText("Admin · 3 people")).toBeVisible();
    await expect(page.getByRole("region", { name: "Invite people" })).toBeVisible();
    await expect(page.getByRole("region", { name: "Server space" })).toBeVisible();
    const people = page.getByRole("region", { name: "People" });
    await expect(people.getByText("Lena (you)")).toBeVisible();
    await expect(people.getByLabel("Role of Lena")).toHaveCount(0);
    await expect(people.getByLabel("Role of Max")).toHaveCount(0);
    await expect(people.getByRole("button", { name: "Remove Max" })).toHaveCount(0);

    const tom = people.getByLabel("Role of Tom");
    await tom.selectOption("admin");
    await expect(tom).toHaveValue("admin");
    await expect(people.getByRole("button", { name: "Remove Tom" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Stop sharing" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Leave folder" })).toBeVisible();
  });

  test("a collaborator only sees the list", async ({ page }) => {
    await page.goto("/?view=share&as=edit");
    await expect(page.getByText("Collaborator · 3 people")).toBeVisible();
    await expect(page.getByRole("region", { name: "Invite people" })).toHaveCount(0);
    await expect(page.getByLabel(/Role of/)).toHaveCount(0);
  });
});

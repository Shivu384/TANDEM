import { expect, test, type BrowserContext, type Page } from "@playwright/test";

const API_URL = process.env.API_URL ?? "http://localhost:8080";

async function signup(page: Page, email: string, password: string, name: string) {
  await page.goto("/signup");
  await page.getByLabel("Name").fill(name);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Create account" }).click();
  await page.waitForURL(/\/onboarding/);
}

async function createWorkspace(page: Page, name: string): Promise<string> {
  await page.getByLabel("Workspace name").fill(name);
  await page.getByRole("button", { name: "Create workspace" }).click();
  await page.waitForURL(/\/w\/[0-9a-f-]+$/);
  const match = page.url().match(/\/w\/([0-9a-f-]+)/);
  if (!match) throw new Error(`Could not extract workspaceId from ${page.url()}`);
  return match[1];
}

async function acceptInviteViaPage(context: BrowserContext, inviteUrl: string) {
  const page = await context.newPage();
  await page.goto(inviteUrl);
  await page.getByRole("button", { name: "Accept invitation" }).click();
  await page.waitForURL(/\/w\/[0-9a-f-]+$/);
  await page.close();
}

test.describe("Tandem E2E Collaboration Suite", () => {
  test("two contexts converge, offline edit merges, viewer is read-only, comment mention notifies, version restore & board sync", async ({
    browser,
  }) => {
    const runId = Date.now();
    const ownerEmail = `e2e-owner-${runId}@example.com`;
    const editorEmail = `e2e-editor-${runId}@example.com`;
    const viewerEmail = `e2e-viewer-${runId}@example.com`;
    const pw = "strongpassword123";

    const ctxOwner = await browser.newContext();
    const ctxEditor = await browser.newContext();
    const ctxViewer = await browser.newContext();

    try {
      const ownerPage = await ctxOwner.newPage();
      await signup(ownerPage, ownerEmail, pw, "Alice Owner");
      const wsId = await createWorkspace(ownerPage, `E2E ${runId}`);

      const editorPage = await ctxEditor.newPage();
      await signup(editorPage, editorEmail, pw, "Bob Editor");

      const viewerPage = await ctxViewer.newPage();
      await signup(viewerPage, viewerEmail, pw, "Carol Viewer");

      // Invite editor & viewer via Settings
      await ownerPage.goto(`/w/${wsId}/settings`);
      await ownerPage.getByRole("tab", { name: "Members" }).click();

      const inviteAndAccept = async (email: string, role: string, ctx: BrowserContext) => {
        await ownerPage.getByLabel("Email").fill(email);
        await ownerPage.getByRole("combobox", { name: "Role" }).click();
        await ownerPage.getByRole("option", { name: role }).click();
        await ownerPage.getByRole("button", { name: "Send invite" }).click();
        const urlInput = ownerPage.locator('input[readonly]').first();
        await expect(urlInput).toBeVisible();
        const inviteUrl = await urlInput.inputValue();
        await acceptInviteViaPage(ctx, inviteUrl);
      };

      await inviteAndAccept(editorEmail, "Editor", ctxEditor);
      await inviteAndAccept(viewerEmail, "Viewer", ctxViewer);

      // 1. Create doc and verify two editors converge
      await ownerPage.goto(`/w/${wsId}`);
      await ownerPage.getByRole("button", { name: "New doc" }).first().click();
      await ownerPage.waitForURL(/\/w\/[0-9a-f-]+\/d\/[0-9a-f-]+$/);
      const docUrl = ownerPage.url();

      await editorPage.goto(docUrl);
      await viewerPage.goto(docUrl);

      await expect(ownerPage.getByText("Connected")).toBeVisible({ timeout: 15_000 });
      await expect(editorPage.getByText("Connected")).toBeVisible({ timeout: 15_000 });

      const ownerEditor = ownerPage.locator(".bn-editor").first();
      await ownerEditor.click();
      await ownerPage.keyboard.type("Hello from Alice");
      await expect(editorPage.locator(".bn-editor")).toContainText("Hello from Alice", {
        timeout: 10_000,
      });

      // 2. Viewer is read-only
      await expect(viewerPage.getByText(/read-only/i)).toBeVisible({ timeout: 10_000 });

      // 3. Save version v1, edit further, then restore v1 and confirm second editor syncs
      await ownerPage.getByRole("button", { name: "Version history" }).click();
      await ownerPage.getByPlaceholder(/Version name/i).fill("v1 baseline");
      await ownerPage.getByRole("button", { name: "Save" }).click();
      await expect(ownerPage.getByText("v1 baseline")).toBeVisible();
      await ownerPage.keyboard.press("Escape");

      await ownerEditor.click();
      await ownerPage.keyboard.type(" EXTRA_TEXT");
      await expect(editorPage.locator(".bn-editor")).toContainText("EXTRA_TEXT", {
        timeout: 10_000,
      });

      await ownerPage.getByRole("button", { name: "Version history" }).click();
      await ownerPage.getByText("v1 baseline").click();
      await ownerPage.getByRole("button", { name: "Restore" }).click();
      await ownerPage.getByRole("button", { name: "Restore version" }).click();
      await expect(editorPage.locator(".bn-editor")).not.toContainText("EXTRA_TEXT", {
        timeout: 10_000,
      });

      // 4. Offline edit via context.setOffline merges on reconnect
      await ctxEditor.setOffline(true);
      await expect(editorPage.getByText(/Offline/i)).toBeVisible({ timeout: 10_000 });
      await editorPage.locator(".bn-editor").click();
      await editorPage.keyboard.type(" OFFLINE_MERGE");
      await ctxEditor.setOffline(false);
      await expect(ownerPage.locator(".bn-editor")).toContainText("OFFLINE_MERGE", {
        timeout: 20_000,
      });

      // 5. Comment mention creates a notification for Alice
      await editorPage.getByRole("button", { name: "Comments" }).click();
      await editorPage.getByPlaceholder(/Write a comment/i).fill("@Alice please review");
      await editorPage.getByText("Alice Owner").first().click();
      await editorPage.getByRole("button", { name: "Post" }).click();
      await ownerPage.getByRole("button", { name: "Notifications" }).click();
      await expect(ownerPage.getByText(/mentioned you/i)).toBeVisible({ timeout: 10_000 });

      // 6. Kanban board creation + sync to second editor
      await ownerPage.goto(`/w/${wsId}`);
      await ownerPage.getByRole("button", { name: "New board" }).first().click();
      await ownerPage.waitForURL(/\/w\/[0-9a-f-]+\/d\/[0-9a-f-]+$/);
      const boardUrl = ownerPage.url();
      await editorPage.goto(boardUrl);

      await ownerPage.getByRole("button", { name: "Add card" }).first().click();
      await ownerPage.getByPlaceholder("Card title…").fill("Sync Card Alpha");
      await ownerPage.getByRole("button", { name: "Add", exact: true }).click();
      await expect(editorPage.getByText("Sync Card Alpha")).toBeVisible({ timeout: 10_000 });

      // Verify API reachable check stays clean
      const health = await ownerPage.request.get(`${API_URL}/healthz`);
      expect(health.ok()).toBeTruthy();
    } finally {
      await ctxOwner.close();
      await ctxEditor.close();
      await ctxViewer.close();
    }
  });
});

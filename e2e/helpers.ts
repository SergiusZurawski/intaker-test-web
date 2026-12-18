import { expect, request, type Browser, type Page } from "@playwright/test";

export const API_URL = process.env.E2E_API_URL ?? "http://localhost:5080";

/** Seed users (password pass1234). Jake and Olivia are both in "Main team". */
export const users = {
  jake: { email: "jake.morrison@codehaus.dev", name: "Jake Morrison" },
  olivia: { email: "olivia.reyes@mailhub.net", name: "Olivia Reyes" },
} as const;
const PASSWORD = "pass1234";

/** Main team's seeded "Sprint 1". */
const SPRINT_ID = "c0000001-0000-0000-0000-000000000001";
const SPRINT_NAME = "Sprint 1";

async function apiToken(email: string): Promise<string> {
  const api = await request.newContext({ baseURL: API_URL });
  const response = await api.post("/api/Auth/login", { data: { email, password: PASSWORD } });
  expect(response.ok()).toBeTruthy();
  const { token } = await response.json();
  await api.dispose();
  return token;
}

async function apiAs(email: string) {
  return request.newContext({
    baseURL: API_URL,
    extraHTTPHeaders: { Authorization: `Bearer ${await apiToken(email)}` },
  });
}

/** Creates a task with a unique title through the API (test setup, not under test). */
export async function createTask(email: string): Promise<{ id: string; title: string }> {
  const api = await apiAs(email);
  const title = `E2E comments ${Date.now()}`;
  const response = await api.post("/api/Tasks", { data: { title, sprintId: SPRINT_ID } });
  expect(response.ok()).toBeTruthy();
  const { id } = await response.json();
  await api.dispose();
  return { id, title };
}

/** Adds a comment through the API (to set up another user's comment). */
export async function addCommentViaApi(email: string, taskId: string, body: string) {
  const api = await apiAs(email);
  const response = await api.post(`/api/tasks/${taskId}/comments`, { data: { body } });
  expect(response.status()).toBe(201);
  await api.dispose();
}

/** Deletes the task; its comments are deleted with it, so test data does not pile up. */
export async function deleteTask(email: string, taskId: string) {
  const api = await apiAs(email);
  await api.delete(`/api/Tasks/${taskId}`);
  await api.dispose();
}

/** Logs in through the login page in a fresh browser context and opens the Main team's Sprint 1 board. */
export async function loginAndOpenBoard(browser: Browser, email: string): Promise<Page> {
  const context = await browser.newContext();
  const page = await context.newPage();

  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign In" }).click();
  await page.waitForURL(/\/(dashboard)?$/);
  if (!page.url().endsWith("/dashboard")) await page.goto("/dashboard");

  // Choose the sprint explicitly: the default depends on dates.
  const sprintPicker = page.getByRole("combobox").first();
  await expect(sprintPicker).toBeVisible();
  if (!(await sprintPicker.textContent())?.includes(SPRINT_NAME)) {
    await sprintPicker.click();
    await page.getByRole("option", { name: new RegExp(`^${SPRINT_NAME}\\b`) }).click();
  }
  return page;
}

export function card(page: Page, title: string) {
  return page.locator("[data-rfd-draggable-id]").filter({ hasText: title });
}

/** Opens the task dialog from its board card and returns the comment section. */
export async function openTask(page: Page, title: string) {
  await card(page, title).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: title })).toBeVisible();
  const comments = dialog.getByRole("region", { name: "Comments" });
  // Loaded when either the empty state or the first comment is shown.
  await expect(comments.getByText(/No comments yet/).or(comments.getByRole("article").first())).toBeVisible();
  return { dialog, comments };
}

export async function closeDialog(page: Page) {
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toBeHidden();
}

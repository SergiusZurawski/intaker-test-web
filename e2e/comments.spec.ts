import { test, expect } from "@playwright/test";
import {
  addCommentViaApi,
  card,
  closeDialog,
  createTask,
  deleteTask,
  loginAndOpenBoard,
  openTask,
  users,
} from "./helpers";

let task: { id: string; title: string };

test.beforeEach(async () => {
  task = await createTask(users.jake.email);
});

test.afterEach(async () => {
  await deleteTask(users.jake.email, task.id);
});

test("a team member adds, edits and deletes a comment, and the card count follows", async ({ browser }) => {
  const page = await loginAndOpenBoard(browser, users.olivia.email);
  await expect(card(page, task.title).getByLabel(/comment/)).toHaveCount(0);

  // Add (Ctrl+Enter)
  let { comments } = await openTask(page, task.title);
  await comments.getByLabel("New comment").fill("Blocked until the API change is merged");
  await comments.getByLabel("New comment").press("Control+Enter");
  const mine = comments.getByRole("article", { name: `Comment by ${users.olivia.name}` });
  await expect(mine).toContainText("Blocked until the API change is merged");
  await expect(mine).toContainText("just now");
  await expect(comments.getByLabel("New comment")).toHaveValue("");

  await closeDialog(page);
  await expect(card(page, task.title).getByLabel("1 comment")).toBeVisible();

  // Edit
  ({ comments } = await openTask(page, task.title));
  await mine.getByLabel("Edit comment").click();
  await comments.getByLabel("Edit comment text").fill("Unblocked, API change merged");
  await comments.getByRole("button", { name: "Save" }).click();
  await expect(mine).toContainText("Unblocked, API change merged");
  await expect(mine).toContainText("(edited)");

  // Delete (with confirmation)
  await mine.getByLabel("Delete comment").click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
  await expect(mine).toContainText("Comment deleted");
  await expect(mine).not.toContainText("Unblocked");
  await expect(mine.getByRole("button")).toHaveCount(0);

  await closeDialog(page);
  await expect(card(page, task.title).getByLabel(/comment/)).toHaveCount(0);
});

test("teammates read each other's comments but can only change their own", async ({ browser }) => {
  await addCommentViaApi(users.jake.email, task.id, "Jake's note");

  const page = await loginAndOpenBoard(browser, users.olivia.email);
  await expect(card(page, task.title).getByLabel("1 comment")).toBeVisible();
  const { comments } = await openTask(page, task.title);

  const jakes = comments.getByRole("article", { name: `Comment by ${users.jake.name}` });
  await expect(jakes).toContainText("Jake's note");
  await expect(jakes.getByLabel("Edit comment")).toHaveCount(0);
  await expect(jakes.getByLabel("Delete comment")).toHaveCount(0);
});

test("editing a comment that was changed in another tab shows a conflict and keeps both texts", async ({ browser }) => {
  const tab1 = await loginAndOpenBoard(browser, users.olivia.email);
  const { comments: thread1 } = await openTask(tab1, task.title);
  await thread1.getByLabel("New comment").fill("version 1");
  await thread1.getByRole("button", { name: "Comment" }).click();
  await expect(thread1.getByRole("article")).toContainText("version 1");

  // Second tab opens the same comment...
  const tab2 = await loginAndOpenBoard(browser, users.olivia.email);
  const { comments: thread2 } = await openTask(tab2, task.title);
  await expect(thread2.getByRole("article")).toContainText("version 1");

  // ...tab 1 saves first...
  await thread1.getByLabel("Edit comment").click();
  await thread1.getByLabel("Edit comment text").fill("version 2 from tab 1");
  await thread1.getByRole("button", { name: "Save" }).click();
  await expect(thread1.getByRole("article")).toContainText("version 2 from tab 1");

  // ...then tab 2 saves with its stale copy.
  await thread2.getByLabel("Edit comment").click();
  await thread2.getByLabel("Edit comment text").fill("version 2 from tab 2");
  await thread2.getByRole("button", { name: "Save" }).click();

  // .first(): Radix may also render a screen-reader copy of the toast text.
  await expect(tab2.getByText("Comment was changed elsewhere").first()).toBeVisible();
  await expect(thread2.getByRole("article")).toContainText("version 2 from tab 1");
  await expect(thread2.getByLabel("Edit comment text")).toHaveValue("version 2 from tab 2"); // nothing lost

  // Having seen the latest version, saving again goes through.
  await thread2.getByRole("button", { name: "Save" }).click();
  await expect(thread2.getByLabel("Edit comment text")).toHaveCount(0);
  await expect(thread2.getByRole("article")).toContainText("version 2 from tab 2");
});

test("deleting a task warns how many comments will be deleted", async ({ browser }) => {
  await addCommentViaApi(users.jake.email, task.id, "one");
  await addCommentViaApi(users.jake.email, task.id, "two");

  const page = await loginAndOpenBoard(browser, users.olivia.email);
  const { dialog } = await openTask(page, task.title);
  await dialog.getByRole("button", { name: "Delete" }).click();

  const confirm = page.getByRole("alertdialog");
  await expect(confirm).toContainText("This will also delete 2 comments.");
  await confirm.getByRole("button", { name: "Cancel" }).click(); // afterEach removes the task
});

test("a long thread opens at the newest comment and follows what you send", async ({ browser }) => {
  for (let i = 1; i <= 12; i++) await addCommentViaApi(users.jake.email, task.id, `note ${i}`);
  const page = await loginAndOpenBoard(browser, users.olivia.email);
  const { dialog, comments } = await openTask(page, task.title);
  const note = (i: number) => comments.getByText(`note ${i}`, { exact: true });
  await expect(note(12)).toBeInViewport();

  // Loading earlier comments keeps the reader's place instead of jumping to the oldest one.
  const loadEarlier = comments.getByRole("button", { name: "Load earlier comments" });
  await loadEarlier.click();
  await expect(note(1)).toHaveCount(1);
  await expect(note(3)).toBeInViewport();
  await expect(note(1)).not.toBeInViewport();

  await comments.getByLabel("New comment").fill("my reply");
  await comments.getByLabel("New comment").press("Control+Enter");
  await expect(comments.getByText("my reply")).toBeInViewport();

  // Editing the last comment shows the whole edit box: text, counter and buttons.
  await comments.getByLabel("Edit comment").last().click();
  await expect(comments.getByText("8/2000")).toBeInViewport({ ratio: 1 });
  await expect(comments.getByRole("button", { name: "Save" })).toBeInViewport({ ratio: 1 });
  await comments.getByRole("button", { name: "Cancel" }).click();

  // Same place after opening and cancelling the task edit form.
  await dialog.getByRole("button", { name: "Edit", exact: true }).click();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(comments.getByText("my reply")).toBeInViewport();
});

test("Escape while editing a comment cancels the edit and leaves the task open", async ({ browser }) => {
  await addCommentViaApi(users.olivia.email, task.id, "mine");
  const page = await loginAndOpenBoard(browser, users.olivia.email);
  const { dialog, comments } = await openTask(page, task.title);

  await comments.getByLabel("Edit comment").click();
  await comments.getByLabel("Edit comment text").press("Escape");
  await expect(comments.getByLabel("Edit comment text")).toHaveCount(0);
  await expect(dialog).toBeVisible();
  await expect(comments.getByText("mine")).toBeVisible();

  await closeDialog(page); // a second Escape closes the task as usual
});

test("an unsent comment survives opening and cancelling the task edit form", async ({ browser }) => {
  const page = await loginAndOpenBoard(browser, users.olivia.email);
  const { dialog, comments } = await openTask(page, task.title);

  await comments.getByLabel("New comment").fill("half written");
  await dialog.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(dialog.getByLabel("New comment")).toBeHidden();
  await dialog.getByRole("button", { name: "Cancel" }).click();

  await expect(comments.getByLabel("New comment")).toHaveValue("half written");
});

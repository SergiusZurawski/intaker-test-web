import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { TaskComments } from "@/components/TaskComments";
import { resetUiSettingsCache } from "@/hooks/use-ui-settings";
import type { CommentDto, CommentPageDto } from "@/lib/api";
import * as api from "@/lib/api";

vi.mock("@/lib/api", () => ({
  getComments: vi.fn(),
  createComment: vi.fn(),
  updateComment: vi.fn(),
  deleteComment: vi.fn(),
  getUiSettings: vi.fn(),
}));

const toastMock = vi.fn();
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: toastMock }) }));

const mocked = vi.mocked(api);
const TASK_ID = "d0000000-0000-0000-0000-000000000001";

function comment(overrides: Partial<CommentDto> = {}): CommentDto {
  return {
    id: crypto.randomUUID(),
    taskId: TASK_ID,
    authorId: "jake",
    authorName: "Jake Morrison",
    body: "Looks good",
    createdAtUtc: new Date(Date.now() - 5 * 60_000).toISOString(),
    editedAtUtc: null,
    isDeleted: false,
    rowVersion: "AAAAAAAAB9E=",
    canEdit: true,
    canDelete: true,
    ...overrides,
  };
}

function page(items: CommentDto[], nextCursor: string | null = null): CommentPageDto {
  return { items, nextCursor };
}

/** A promise we resolve/reject from the test, to look at the UI while a request is in flight. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const newCommentBox = () => screen.getByLabelText("New comment");
const typeComment = (text: string) => fireEvent.change(newCommentBox(), { target: { value: text } });
const sendButton = () => screen.getByRole("button", { name: "Comment" });

beforeEach(() => {
  vi.clearAllMocks();
  resetUiSettingsCache();
  mocked.getUiSettings.mockResolvedValue({ comments: { maxLength: 2000, pageSize: 10 } });
});

describe("TaskComments — thread", () => {
  it("shows comments oldest first, an edited marker and a placeholder for deleted ones", async () => {
    mocked.getComments.mockResolvedValue(
      page([
        comment({ body: "first", editedAtUtc: new Date().toISOString() }),
        comment({ body: null, isDeleted: true, canEdit: false, canDelete: false }),
        comment({ body: "third" }),
      ])
    );

    render(<TaskComments taskId={TASK_ID} />);

    const articles = await screen.findAllByRole("article");
    expect(articles.map((a) => a.textContent)).toEqual([
      expect.stringContaining("first"),
      expect.stringContaining("Comment deleted"),
      expect.stringContaining("third"),
    ]);
    expect(within(articles[0]).getByText("(edited)")).toBeInTheDocument();
    expect(within(articles[1]).queryByRole("button")).not.toBeInTheDocument();
  });

  it("shows edit and delete only where the API allows them", async () => {
    mocked.getComments.mockResolvedValue(
      page([
        comment({ authorName: "Mine", canEdit: true, canDelete: true }),
        comment({ authorName: "Teammate", canEdit: false, canDelete: false }),
      ])
    );

    render(<TaskComments taskId={TASK_ID} />);

    const mine = await screen.findByRole("article", { name: "Comment by Mine" });
    const theirs = screen.getByRole("article", { name: "Comment by Teammate" });
    expect(within(mine).getByLabelText("Edit comment")).toBeInTheDocument();
    expect(within(mine).getByLabelText("Delete comment")).toBeInTheDocument();
    expect(within(theirs).queryByLabelText("Edit comment")).not.toBeInTheDocument();
    expect(within(theirs).queryByLabelText("Delete comment")).not.toBeInTheDocument();
  });

  it("renders user text as text, not HTML", async () => {
    mocked.getComments.mockResolvedValue(page([comment({ body: "<img src=x onerror=alert(1)>" })]));

    const { container } = render(<TaskComments taskId={TASK_ID} />);

    expect(await screen.findByText("<img src=x onerror=alert(1)>")).toBeInTheDocument();
    expect(container.querySelector("img")).toBeNull();
  });

  it("loads earlier comments with the cursor and puts them above", async () => {
    mocked.getComments
      .mockResolvedValueOnce(page([comment({ body: "newer" })], "cursor-1"))
      .mockResolvedValueOnce(page([comment({ body: "older" })], null));

    render(<TaskComments taskId={TASK_ID} />);
    fireEvent.click(await screen.findByRole("button", { name: "Load earlier comments" }));

    await waitFor(() => expect(screen.getAllByRole("article")).toHaveLength(2));
    expect(mocked.getComments).toHaveBeenLastCalledWith(TASK_ID, "cursor-1");
    expect(screen.getAllByRole("article").map((a) => a.textContent)).toEqual([
      expect.stringContaining("older"),
      expect.stringContaining("newer"),
    ]);
    expect(screen.queryByRole("button", { name: "Load earlier comments" })).not.toBeInTheDocument();
  });

  it("shows an empty state", async () => {
    mocked.getComments.mockResolvedValue(page([]));

    render(<TaskComments taskId={TASK_ID} />);

    expect(await screen.findByText(/No comments yet/)).toBeInTheDocument();
  });
});

describe("TaskComments — adding", () => {
  beforeEach(() => {
    mocked.getComments.mockResolvedValue(page([]));
  });

  it("shows the comment immediately, then the saved version, and reports the new count", async () => {
    const request = deferred<CommentDto>();
    mocked.createComment.mockReturnValue(request.promise);
    const onCountChange = vi.fn();
    render(<TaskComments taskId={TASK_ID} onCountChange={onCountChange} />);
    await screen.findByText(/No comments yet/);

    typeComment("  PR is up  ");
    fireEvent.click(sendButton());

    // Optimistic: visible while the request is still running.
    expect(screen.getByText("PR is up")).toBeInTheDocument();
    expect(screen.getByText("sending…")).toBeInTheDocument();
    expect(newCommentBox()).toHaveValue("");

    request.resolve(comment({ body: "PR is up", authorName: "Jake Morrison" }));

    await waitFor(() => expect(screen.queryByText("sending…")).not.toBeInTheDocument());
    expect(screen.getAllByRole("article")).toHaveLength(1);
    expect(mocked.createComment).toHaveBeenCalledWith(TASK_ID, "PR is up", expect.any(String));
    expect(onCountChange).toHaveBeenCalledWith(1);
  });

  it("rolls back on failure, gives the text back and retries with the same idempotency key", async () => {
    mocked.createComment.mockRejectedValueOnce({ message: "Network down" });
    render(<TaskComments taskId={TASK_ID} />);
    await screen.findByText(/No comments yet/);

    typeComment("retry me");
    fireEvent.click(sendButton());

    await waitFor(() => expect(newCommentBox()).toHaveValue("retry me"));
    expect(screen.queryAllByRole("article")).toHaveLength(0);
    expect(toastMock).toHaveBeenCalledWith(
      expect.objectContaining({ variant: "destructive", title: "Failed to add comment", description: "Network down" })
    );

    mocked.createComment.mockResolvedValueOnce(comment({ body: "retry me" }));
    fireEvent.click(sendButton());

    await waitFor(() => expect(mocked.createComment).toHaveBeenCalledTimes(2));
    const [first, second] = mocked.createComment.mock.calls;
    expect(second[2]).toBe(first[2]);
  });

  it("uses a new idempotency key for a different comment", async () => {
    mocked.createComment.mockImplementation(async (_t, body) => comment({ body }));
    render(<TaskComments taskId={TASK_ID} />);
    await screen.findByText(/No comments yet/);

    typeComment("one");
    fireEvent.click(sendButton());
    await screen.findByText("one");
    typeComment("two");
    fireEvent.click(sendButton());
    await screen.findByText("two");

    const [first, second] = mocked.createComment.mock.calls;
    expect(second[2]).not.toBe(first[2]);
  });

  it("sends with Ctrl+Enter", async () => {
    mocked.createComment.mockResolvedValue(comment({ body: "keyboard" }));
    render(<TaskComments taskId={TASK_ID} />);
    await screen.findByText(/No comments yet/);

    typeComment("keyboard");
    fireEvent.keyDown(newCommentBox(), { key: "Enter", ctrlKey: true });

    await waitFor(() => expect(mocked.createComment).toHaveBeenCalledTimes(1));
  });

  it("disables sending empty text and shows the counter with the configured limit", async () => {
    mocked.getUiSettings.mockResolvedValue({ comments: { maxLength: 50, pageSize: 10 } });
    render(<TaskComments taskId={TASK_ID} />);

    expect(await screen.findByText("0/50")).toBeInTheDocument();
    expect(sendButton()).toBeDisabled();

    typeComment("   ");
    expect(sendButton()).toBeDisabled();

    typeComment("hello");
    expect(screen.getByText("5/50")).toBeInTheDocument();
    expect(sendButton()).toBeEnabled();
    expect(newCommentBox()).toHaveAttribute("maxLength", "50");
  });

  it("falls back to the built-in limits when settings cannot be loaded", async () => {
    mocked.getUiSettings.mockRejectedValue({ message: "down" });
    render(<TaskComments taskId={TASK_ID} />);

    await screen.findByText(/No comments yet/);
    expect(screen.getByText("0/2000")).toBeInTheDocument();
  });
});

describe("TaskComments — editing and deleting", () => {
  it("saves an edit and shows the edited text", async () => {
    const original = comment({ body: "draft" });
    mocked.getComments.mockResolvedValue(page([original]));
    mocked.updateComment.mockResolvedValue({ ...original, body: "final", editedAtUtc: new Date().toISOString() });

    render(<TaskComments taskId={TASK_ID} />);
    fireEvent.click(await screen.findByLabelText("Edit comment"));
    fireEvent.change(screen.getByLabelText("Edit comment text"), { target: { value: "final" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(mocked.updateComment).toHaveBeenCalled());
    expect(await screen.findByText("final")).toBeInTheDocument();
    expect(screen.getByText("(edited)")).toBeInTheDocument();
    expect(mocked.updateComment).toHaveBeenCalledWith(TASK_ID, original.id, "final", original.rowVersion);
  });

  it("on a conflict (409) tells the user and reloads the thread", async () => {
    const original = comment({ body: "v1" });
    mocked.getComments
      .mockResolvedValueOnce(page([original]))
      .mockResolvedValueOnce(page([{ ...original, body: "changed in another tab" }]));
    mocked.updateComment.mockRejectedValue({ message: "conflict", status: 409 });

    render(<TaskComments taskId={TASK_ID} />);
    fireEvent.click(await screen.findByLabelText("Edit comment"));
    fireEvent.change(screen.getByLabelText("Edit comment text"), { target: { value: "v2" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(await screen.findByText("changed in another tab")).toBeInTheDocument();
    expect(toastMock).toHaveBeenCalledWith(expect.objectContaining({ title: "Comment was changed elsewhere" }));
  });

  it("deletes after confirmation and shows the placeholder", async () => {
    const original = comment({ body: "remove me" });
    mocked.getComments.mockResolvedValue(page([original]));
    mocked.deleteComment.mockResolvedValue(undefined);
    const onCountChange = vi.fn();

    render(<TaskComments taskId={TASK_ID} onCountChange={onCountChange} />);
    fireEvent.click(await screen.findByLabelText("Delete comment"));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));

    expect(await screen.findByText("Comment deleted")).toBeInTheDocument();
    expect(screen.queryByText("remove me")).not.toBeInTheDocument();
    expect(mocked.deleteComment).toHaveBeenCalledWith(TASK_ID, original.id, original.rowVersion);
    expect(onCountChange).toHaveBeenCalledWith(-1);
  });

  it("does not delete when the confirmation is cancelled", async () => {
    mocked.getComments.mockResolvedValue(page([comment({ body: "keep me" })]));

    render(<TaskComments taskId={TASK_ID} />);
    fireEvent.click(await screen.findByLabelText("Delete comment"));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Cancel" }));

    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(screen.getByText("keep me")).toBeInTheDocument();
    expect(mocked.deleteComment).not.toHaveBeenCalled();
  });
});

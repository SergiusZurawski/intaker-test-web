import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";
import { TaskDetailDialog } from "@/components/TaskDetailDialog";
import type { TaskDto } from "@/lib/api";
import * as api from "@/lib/api";

vi.mock("@/lib/api", () => ({
  getTask: vi.fn(),
  updateTask: vi.fn(),
  deleteTask: vi.fn(),
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
// The thread has its own tests; here we only check the dialog around it.
vi.mock("@/components/TaskComments", () => ({ TaskComments: () => <div>comments thread</div> }));

const mocked = vi.mocked(api);

function task(commentCount: number): TaskDto {
  return {
    id: "task-1",
    title: "Integrate payments",
    description: null,
    status: "ToDo",
    assigneeId: null,
    assigneeName: null,
    sprintId: "sprint-1",
    createdByUserId: "jake",
    createdAtUtc: "2026-12-18T10:00:00Z",
    updatedAtUtc: null,
    commentCount,
  };
}

async function openDeleteConfirmation(commentCount: number) {
  mocked.getTask.mockResolvedValue(task(commentCount));
  render(
    <TaskDetailDialog taskId="task-1" open onOpenChange={() => {}} members={[]} onUpdated={() => {}} onDeleted={() => {}} />
  );
  expect(await screen.findByText("comments thread")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /Delete/ }));
  return within(await screen.findByRole("alertdialog"));
}

beforeEach(() => vi.clearAllMocks());

describe("TaskDetailDialog — delete warning", () => {
  it("warns how many comments will be deleted with the task", async () => {
    const dialog = await openDeleteConfirmation(3);
    expect(dialog.getByText(/This will also delete 3 comments\./)).toBeInTheDocument();
  });

  it("uses the singular for one comment", async () => {
    const dialog = await openDeleteConfirmation(1);
    expect(dialog.getByText(/This will also delete 1 comment\./)).toBeInTheDocument();
  });

  it("keeps the original text when there are no comments", async () => {
    const dialog = await openDeleteConfirmation(0);
    expect(dialog.getByText("Are you sure? This cannot be undone.")).toBeInTheDocument();
  });
});

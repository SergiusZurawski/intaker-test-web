import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, MessageSquare, Pencil, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  getComments,
  createComment,
  updateComment,
  deleteComment,
  type CommentDto,
  type ErrorResponse,
} from "@/lib/api";
import { formatRelativeTime, newIdempotencyKey } from "@/lib/comment-utils";
import { useUiSettings } from "@/hooks/use-ui-settings";
import { useToast } from "@/hooks/use-toast";

/** A comment in the thread; optimistic ones are shown while the request is in flight. */
type ThreadItem = CommentDto & { pending?: boolean };

interface TaskCommentsProps {
  taskId: string;
  /** Called with +1 / -1 when the number of (non-deleted) comments changes. */
  onCountChange?: (delta: number) => void;
}

function getInitials(name: string): string {
  return name
    .split(" ")
    .map((n) => n[0])
    .join("")
    .toUpperCase()
    .slice(0, 2);
}

const isConflictOrGone = (err: ErrorResponse) => err.status === 409 || err.status === 404;

export function TaskComments({ taskId, onCountChange }: TaskCommentsProps) {
  const { toast } = useToast();
  const { comments: limits } = useUiSettings();

  const [items, setItems] = useState<ThreadItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingEarlier, setLoadingEarlier] = useState(false);

  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  // Idempotency key of the last failed submission: reused if the same text is sent again (a retry).
  const pendingSubmission = useRef<{ body: string; key: string } | null>(null);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<CommentDto | null>(null);
  const [deleting, setDeleting] = useState(false);

  const showError = useCallback(
    (title: string, err: unknown) => {
      const apiErr = err as ErrorResponse;
      toast({ variant: "destructive", title, description: apiErr?.message || "Please try again." });
    },
    [toast]
  );

  const loadNewest = useCallback(async () => {
    setLoading(true);
    try {
      const page = await getComments(taskId);
      setItems(page.items);
      setNextCursor(page.nextCursor);
    } catch (err) {
      showError("Failed to load comments", err);
    } finally {
      setLoading(false);
    }
  }, [taskId, showError]);

  useEffect(() => {
    setItems([]);
    setNextCursor(null);
    setDraft("");
    setEditingId(null);
    pendingSubmission.current = null;
    loadNewest();
  }, [loadNewest]);

  const loadEarlier = async () => {
    if (!nextCursor) return;
    setLoadingEarlier(true);
    try {
      const page = await getComments(taskId, nextCursor);
      setItems((current) => [...page.items, ...current]);
      setNextCursor(page.nextCursor);
    } catch (err) {
      showError("Failed to load earlier comments", err);
    } finally {
      setLoadingEarlier(false);
    }
  };

  const trimmedDraft = draft.trim();
  const draftTooLong = trimmedDraft.length > limits.maxLength;
  const canSend = trimmedDraft.length > 0 && !draftTooLong && !sending;

  const handleSend = async () => {
    if (!canSend) return;
    const body = trimmedDraft;

    // Same text as a failed attempt = retry of the same submission -> same key (no duplicate).
    const key =
      pendingSubmission.current?.body === body ? pendingSubmission.current.key : newIdempotencyKey();
    pendingSubmission.current = { body, key };

    // Optimistic: show the comment right away, replace it with the server version on success.
    const tempId = `pending-${key}`;
    const optimistic: ThreadItem = {
      id: tempId,
      taskId,
      authorId: "",
      authorName: "You",
      body,
      createdAtUtc: new Date().toISOString(),
      editedAtUtc: null,
      isDeleted: false,
      rowVersion: "",
      canEdit: false,
      canDelete: false,
      pending: true,
    };
    setItems((current) => [...current, optimistic]);
    setDraft("");
    setSending(true);

    try {
      const saved = await createComment(taskId, body, key);
      setItems((current) => {
        const withoutTemp = current.filter((c) => c.id !== tempId);
        // A replayed request returns a comment we may already show.
        return withoutTemp.some((c) => c.id === saved.id) ? withoutTemp : [...withoutTemp, saved];
      });
      pendingSubmission.current = null;
      onCountChange?.(1);
    } catch (err) {
      // Roll back and give the text back so the user can retry (with the same key).
      setItems((current) => current.filter((c) => c.id !== tempId));
      setDraft(body);
      showError("Failed to add comment", err);
    } finally {
      setSending(false);
    }
  };

  const startEdit = (comment: CommentDto) => {
    setEditingId(comment.id);
    setEditDraft(comment.body ?? "");
  };

  const handleSaveEdit = async (comment: CommentDto) => {
    const body = editDraft.trim();
    if (!body || body.length > limits.maxLength) return;
    setSavingEdit(true);
    try {
      const saved = await updateComment(taskId, comment.id, body, comment.rowVersion);
      setItems((current) => current.map((c) => (c.id === saved.id ? saved : c)));
      setEditingId(null);
    } catch (err) {
      const apiErr = err as ErrorResponse;
      if (isConflictOrGone(apiErr)) {
        // Changed or deleted elsewhere (other tab/device): show the current state.
        toast({
          variant: "destructive",
          title: "Comment was changed elsewhere",
          description: "We reloaded the comments. Please check and try again.",
        });
        setEditingId(null);
        await loadNewest();
      } else {
        showError("Failed to update comment", err);
      }
    } finally {
      setSavingEdit(false);
    }
  };

  const handleConfirmDelete = async () => {
    const comment = deleteTarget;
    if (!comment) return;
    setDeleting(true);
    try {
      await deleteComment(taskId, comment.id, comment.rowVersion);
      setItems((current) =>
        current.map((c) =>
          c.id === comment.id
            ? { ...c, isDeleted: true, body: null, editedAtUtc: null, canEdit: false, canDelete: false }
            : c
        )
      );
      onCountChange?.(-1);
    } catch (err) {
      const apiErr = err as ErrorResponse;
      if (isConflictOrGone(apiErr)) {
        toast({
          variant: "destructive",
          title: "Comment was changed elsewhere",
          description: "We reloaded the comments. Please check and try again.",
        });
        await loadNewest();
      } else {
        showError("Failed to delete comment", err);
      }
    } finally {
      setDeleting(false);
      setDeleteTarget(null);
    }
  };

  return (
    <section aria-label="Comments" className="space-y-3">
      <div className="flex items-center gap-1.5 text-sm font-medium text-muted-foreground">
        <MessageSquare className="h-4 w-4" />
        Comments
      </div>

      {loading ? (
        <div className="flex justify-center py-4">
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" aria-label="Loading comments" />
        </div>
      ) : (
        <div className="space-y-3 max-h-72 overflow-y-auto pr-1">
          {nextCursor && (
            <Button
              variant="ghost"
              size="sm"
              className="w-full text-xs"
              onClick={loadEarlier}
              disabled={loadingEarlier}
            >
              {loadingEarlier && <Loader2 className="h-3 w-3 animate-spin mr-1.5" />}
              Load earlier comments
            </Button>
          )}

          {items.length === 0 && (
            <p className="text-sm text-muted-foreground italic">No comments yet — start the discussion.</p>
          )}

          {items.map((comment) => (
            <article
              key={comment.id}
              aria-label={`Comment by ${comment.authorName}`}
              className={`flex gap-2 ${comment.pending ? "opacity-60" : ""}`}
            >
              <Avatar className="h-6 w-6 shrink-0">
                <AvatarFallback className="text-[10px] bg-primary/10 text-primary">
                  {getInitials(comment.authorName)}
                </AvatarFallback>
              </Avatar>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  <span className="font-medium text-foreground">{comment.authorName}</span>
                  <time dateTime={comment.createdAtUtc} title={new Date(comment.createdAtUtc).toLocaleString()}>
                    {comment.pending ? "sending…" : formatRelativeTime(comment.createdAtUtc)}
                  </time>
                  {comment.editedAtUtc && (
                    <span title={`Edited ${new Date(comment.editedAtUtc).toLocaleString()}`}>(edited)</span>
                  )}
                  {!comment.isDeleted && editingId !== comment.id && (
                    <span className="ml-auto flex gap-1">
                      {comment.canEdit && (
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-6 w-6"
                          aria-label="Edit comment"
                          onClick={() => startEdit(comment)}
                        >
                          <Pencil className="h-3 w-3" />
                        </Button>
                      )}
                      {comment.canDelete && (
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-6 w-6"
                          aria-label="Delete comment"
                          onClick={() => setDeleteTarget(comment)}
                        >
                          <Trash2 className="h-3 w-3" />
                        </Button>
                      )}
                    </span>
                  )}
                </div>

                {comment.isDeleted ? (
                  <p className="text-sm italic text-muted-foreground">Comment deleted</p>
                ) : editingId === comment.id ? (
                  <div className="space-y-2 mt-1">
                    <Textarea
                      aria-label="Edit comment text"
                      value={editDraft}
                      maxLength={limits.maxLength}
                      onChange={(e) => setEditDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) handleSaveEdit(comment);
                        if (e.key === "Escape") setEditingId(null);
                      }}
                      autoFocus
                    />
                    <div className="flex justify-end gap-2">
                      <Button variant="outline" size="sm" onClick={() => setEditingId(null)} disabled={savingEdit}>
                        Cancel
                      </Button>
                      <Button
                        size="sm"
                        onClick={() => handleSaveEdit(comment)}
                        disabled={savingEdit || !editDraft.trim()}
                      >
                        {savingEdit && <Loader2 className="h-3 w-3 animate-spin mr-1.5" />}
                        Save
                      </Button>
                    </div>
                  </div>
                ) : (
                  // Rendered as text (React escapes it): no HTML from users.
                  <p className="text-sm whitespace-pre-wrap break-words">{comment.body}</p>
                )}
              </div>
            </article>
          ))}
        </div>
      )}

      <div className="space-y-1.5">
        <Textarea
          aria-label="New comment"
          placeholder="Write a comment… (Ctrl+Enter to send)"
          value={draft}
          maxLength={limits.maxLength}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              handleSend();
            }
          }}
        />
        <div className="flex items-center justify-between">
          <span className={`text-xs ${draftTooLong ? "text-destructive" : "text-muted-foreground"}`}>
            {trimmedDraft.length}/{limits.maxLength}
          </span>
          <Button size="sm" onClick={handleSend} disabled={!canSend}>
            {sending && <Loader2 className="h-3 w-3 animate-spin mr-1.5" />}
            Comment
          </Button>
        </div>
      </div>

      <AlertDialog open={deleteTarget !== null} onOpenChange={(open) => !open && setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete comment</AlertDialogTitle>
            <AlertDialogDescription>
              The comment will be replaced with "Comment deleted" for everyone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleConfirmDelete}
              disabled={deleting}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

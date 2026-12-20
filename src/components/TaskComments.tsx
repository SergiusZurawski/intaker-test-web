import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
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

/**
 * Puts a freshly loaded thread on screen without dropping comments that were sent while it was
 * loading: the response may have been produced before they were saved.
 */
function mergeLoaded(loaded: CommentDto[], current: ThreadItem[]): ThreadItem[] {
  const loadedIds = new Set(loaded.map((c) => c.id));
  const newest = loaded.length > 0 ? Date.parse(loaded[loaded.length - 1].createdAtUtc) : -Infinity;
  return [
    ...loaded,
    ...current.filter((c) => !loadedIds.has(c.id) && (c.pending || Date.parse(c.createdAtUtc) >= newest)),
  ];
}

/** Joins two texts the user typed, so neither replaces the other. */
const joinText = (first: string, second: string) => (second.trim() ? `${first}\n\n${second}` : first);

const isConflictOrGone = (err: ErrorResponse) => err.status === 409 || err.status === 404;

/** "10/2000": the length that counts towards the limit (the API trims the text). */
function CharacterCount({ text, max }: { text: string; max: number }) {
  const length = text.trim().length;
  return (
    <span className={`text-xs ${length > max ? "text-destructive" : "text-muted-foreground"}`}>
      {length}/{max}
    </span>
  );
}

export function TaskComments({ taskId, onCountChange }: TaskCommentsProps) {
  const { toast } = useToast();
  const { comments: limits } = useUiSettings();

  const [items, setItems] = useState<ThreadItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [loadingEarlier, setLoadingEarlier] = useState(false);

  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  // Idempotency key of the last failed submission: reused if the same text is sent again (a retry).
  const pendingSubmission = useRef<{ body: string; key: string } | null>(null);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);
  // The comment changed elsewhere while it was being edited: show that version next to the user's text.
  const [editConflict, setEditConflict] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<CommentDto | null>(null);
  const [deleting, setDeleting] = useState(false);

  const listRef = useRef<HTMLDivElement>(null);
  // What to do with the scroll position after the next render of the thread.
  const scrollToNewest = useRef(false);
  const keepPositionFrom = useRef<{ top: number; height: number } | null>(null);
  // Increased by every (re)load, so a slower "load earlier" response for the old thread is ignored.
  const threadVersion = useRef(0);

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    if (scrollToNewest.current) {
      list.scrollTop = list.scrollHeight;
    } else if (keepPositionFrom.current) {
      // Earlier comments were added above: stay on the comment the user was reading.
      const { top, height } = keepPositionFrom.current;
      list.scrollTop = top + list.scrollHeight - height;
    }
    scrollToNewest.current = false;
    keepPositionFrom.current = null;
  }, [items, loading]);

  // The edit box is taller than the comment it replaces: keep all of it, including Save, in view.
  const editBoxRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (editingId) editBoxRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [editingId, editConflict]);

  const showError = useCallback(
    (title: string, err: unknown) => {
      const apiErr = err as ErrorResponse;
      toast({ variant: "destructive", title, description: apiErr?.message || "Please try again." });
    },
    [toast]
  );

  const loadNewest = useCallback(async () => {
    threadVersion.current++;
    setLoading(true);
    setLoadFailed(false);
    try {
      const page = await getComments(taskId);
      scrollToNewest.current = true;
      setItems((current) => mergeLoaded(page.items, current));
      setNextCursor(page.nextCursor);
    } catch {
      setLoadFailed(true);
    } finally {
      setLoading(false);
    }
  }, [taskId]);

  /**
   * Reloads the thread after a conflict, going back far enough to include the given comment.
   * Returns its current state, or undefined if it is not in the thread.
   */
  const reloadAround = async (commentId: string): Promise<CommentDto | undefined> => {
    threadVersion.current++;
    let loaded: CommentDto[] = [];
    let cursor: string | null = null;
    let found: CommentDto | undefined;
    do {
      const page = await getComments(taskId, cursor);
      loaded = [...page.items, ...loaded];
      cursor = page.nextCursor;
      found = page.items.find((c) => c.id === commentId);
    } while (!found && cursor);

    setItems((current) => mergeLoaded(loaded, current));
    setNextCursor(cursor);
    return found;
  };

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
    const version = threadVersion.current;
    setLoadingEarlier(true);
    try {
      const page = await getComments(taskId, nextCursor);
      if (version !== threadVersion.current) return; // the thread was reloaded meanwhile
      const list = listRef.current;
      if (list) keepPositionFrom.current = { top: list.scrollTop, height: list.scrollHeight };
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
  // Looked up in the thread, so the new comment box comes back even if the edited comment is gone.
  const isEditing = items.some((c) => c.id === editingId && !c.isDeleted);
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
    scrollToNewest.current = true;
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
      // Roll back and give the text back so the user can retry (with the same key),
      // keeping anything typed while the request was in flight.
      setItems((current) => current.filter((c) => c.id !== tempId));
      setDraft((typedSince) => joinText(body, typedSince));
      showError("Failed to add comment", err);
    } finally {
      setSending(false);
    }
  };

  const startEdit = (comment: CommentDto) => {
    setEditingId(comment.id);
    setEditDraft(comment.body ?? "");
    setEditConflict(false);
  };

  /** The comment was changed or deleted elsewhere: show its current state, but never drop the user's text. */
  const recoverEdit = async (comment: CommentDto, body: string) => {
    let latest: CommentDto | undefined;
    try {
      latest = await reloadAround(comment.id);
    } catch (err) {
      showError("Failed to reload comments", err); // the edit box stays open with the text
      return;
    }

    if (latest && !latest.isDeleted) {
      setEditConflict(true); // saving again uses the reloaded rowVersion
      toast({
        variant: "destructive",
        title: "Comment was changed elsewhere",
        description: "Your text is still here. Check the latest version, then save again or cancel.",
      });
    } else {
      setEditingId(null);
      setDraft((current) => joinText(body, current));
      toast({
        variant: "destructive",
        title: "Comment was deleted elsewhere",
        description: "Your text was moved to the new comment box.",
      });
    }
  };

  const handleSaveEdit = async (comment: CommentDto) => {
    const body = editDraft.trim();
    if (savingEdit) return; // the keyboard shortcut is not disabled like the button
    if (!body || body.length > limits.maxLength) return;
    setSavingEdit(true);
    try {
      const saved = await updateComment(taskId, comment.id, body, comment.rowVersion);
      setItems((current) => current.map((c) => (c.id === saved.id ? saved : c)));
      setEditingId(null);
    } catch (err) {
      const apiErr = err as ErrorResponse;
      if (isConflictOrGone(apiErr)) {
        await recoverEdit(comment, body);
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
        await reloadAround(comment.id).catch((e) => showError("Failed to reload comments", e));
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
        <div ref={listRef} className="space-y-3 max-h-72 overflow-y-auto [overflow-anchor:none] pr-1">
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

          {loadFailed && (
            <div role="alert" className="flex items-center justify-between gap-2 text-sm text-destructive">
              Couldn't load comments.
              <Button variant="outline" size="sm" onClick={loadNewest}>
                Try again
              </Button>
            </div>
          )}

          {!loadFailed && items.length === 0 && (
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
                  // data-cancel-on-escape: tells the task dialog that Escape here cancels the edit only.
                  <div
                    ref={editBoxRef}
                    className="space-y-2 mt-1"
                    data-cancel-on-escape
                    onKeyDown={(e) => {
                      if (e.key === "Escape" && !savingEdit) setEditingId(null);
                    }}
                  >
                    {editConflict && (
                      <div className="rounded border p-2 text-xs text-muted-foreground">
                        <p className="font-medium">Latest version</p>
                        <p className="whitespace-pre-wrap break-words">{comment.body}</p>
                      </div>
                    )}
                    <Textarea
                      aria-label="Edit comment text"
                      value={editDraft}
                      maxLength={limits.maxLength}
                      onChange={(e) => setEditDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) handleSaveEdit(comment);
                      }}
                      autoFocus
                    />
                    <div className="flex items-center gap-2">
                      <span className="mr-auto">
                        <CharacterCount text={editDraft} max={limits.maxLength} />
                      </span>
                      <Button variant="outline" size="sm" onClick={() => setEditingId(null)} disabled={savingEdit}>
                        Cancel
                      </Button>
                      <Button
                        size="sm"
                        onClick={() => handleSaveEdit(comment)}
                        disabled={savingEdit || !editDraft.trim() || editDraft.trim().length > limits.maxLength}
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

      {/* One box at a time: while editing, only the edit box is shown. The unsent draft is kept. */}
      {!isEditing && (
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
            <CharacterCount text={draft} max={limits.maxLength} />
            <Button size="sm" onClick={handleSend} disabled={!canSend}>
              {sending && <Loader2 className="h-3 w-3 animate-spin mr-1.5" />}
              Comment
            </Button>
          </div>
        </div>
      )}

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

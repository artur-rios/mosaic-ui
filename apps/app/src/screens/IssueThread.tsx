import type { Comment } from '@mosaic/core';
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import { renderMarkdown } from '../editor/render-markdown';
import type { CommentsState } from '../stores/comments-store';

/** When a comment was written or edited, in the device's language and time zone. */
const WHEN = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** What the confirmation of a deletion says (UC-64 step 4): a deleted comment is gone on every device, for good. */
export const DELETE_NOTICE =
  'It leaves the thread on every device, and cannot be restored. Its text stays in the issue’s history.';

/** Who wrote `comment`: its device's name, an agent device's said so (FR-IS-13). */
export function writerText(comment: Comment): string {
  const name = comment.device.current ? `${comment.device.name} (this device)` : comment.device.name;
  return comment.device.agent ? `${name}, an agent device` : name;
}

/** Closes a dialog on Escape. */
function onEscape(close: () => void) {
  return (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      close();
    }
  };
}

/** A comment's Markdown box: labelled, its refusal said under it (AF-01). */
function CommentBox({
  label,
  value,
  error,
  onChange,
}: {
  label: string;
  value: string;
  error: string | undefined;
  onChange: (value: string) => void;
}) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <textarea
        id={id}
        rows={4}
        value={value}
        aria-invalid={error === undefined ? undefined : true}
        aria-describedby={[`${id}-hint`, ...(error === undefined ? [] : [`${id}-error`])].join(' ')}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      />
      <p id={`${id}-hint`} className="field-hint">
        Markdown, shown as a note in read mode shows it.
      </p>
      {error === undefined ? null : (
        <p id={`${id}-error`} className="field-error">
          {error}
        </p>
      )}
    </div>
  );
}

/** Asks whether to delete a comment (step 4); Cancel, or Escape, answers no, and has the focus first. */
function DeleteQuestion({ onConfirm, onCancel }: { onConfirm: () => void; onCancel: () => void }) {
  const id = useId();
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    cancel.current?.focus();
  }, []);
  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-description`}
      className="shell-dialog issue-comment-question"
      onKeyDown={onEscape(onCancel)}
    >
      <h3 id={`${id}-title`}>Delete this comment?</h3>
      <p id={`${id}-description`}>{DELETE_NOTICE}</p>
      <div className="shell-dialog-actions">
        <button ref={cancel} type="button" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="button-danger" onClick={onConfirm}>
          Delete the comment
        </button>
      </div>
    </div>
  );
}

/** One comment of the thread: its writer, time and text, and its Edit and Delete when this device may change it. */
function CommentItem({ store, comment }: { store: StoreApi<CommentsState>; comment: Comment }) {
  const saving = useStore(store, (state) => state.saving);
  const problem = useStore(store, (state) => state.problem);
  const edit = useStore(store, (state) => state.edit);
  const remove = useStore(store, (state) => state.remove);
  const [editing, setEditing] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const deleteButton = useRef<HTMLButtonElement>(null);
  const body = useMemo(() => renderMarkdown(comment.body), [comment.body]);
  const error =
    problem !== null && typeof problem.of === 'object' && problem.of.comment === comment.id
      ? problem.message
      : undefined;
  const writer = writerText(comment);

  return (
    <li className="issue-comment" aria-label={`Comment by ${writer}`}>
      <p className="issue-comment-header">
        <span className="issue-comment-writer">{writer}</span>
        {', '}
        <time dateTime={comment.createdAt.toISOString()}>{WHEN.format(comment.createdAt)}</time>
        {comment.editedAt === null ? null : (
          <>
            {', '}
            <time className="issue-comment-edited" dateTime={comment.editedAt.toISOString()}>
              {`edited ${WHEN.format(comment.editedAt)}`}
            </time>
          </>
        )}
      </p>
      {editing === null ? (
        <div className="note-read issue-comment-body">{body}</div>
      ) : (
        <form
          aria-label="Edit the comment"
          className="issue-comment-form"
          onSubmit={(event) => {
            event.preventDefault();
            void edit(comment.id, editing).then((done) => {
              if (done) {
                setEditing(null);
              }
            });
          }}
        >
          <CommentBox label="Comment" value={editing} error={error} onChange={setEditing} />
          <div className="task-detail-actions">
            <button type="submit" disabled={saving}>
              Save the comment
            </button>
            <button
              type="button"
              className="button-quiet"
              onClick={() => {
                setEditing(null);
                store.getState().clearProblem();
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      )}
      {editing === null && error !== undefined ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}
      {!comment.mayChange || editing !== null ? null : (
        <div className="task-detail-actions">
          <button
            type="button"
            className="button-quiet"
            disabled={saving}
            onClick={() => {
              setEditing(comment.body);
            }}
          >
            Edit
          </button>
          <button
            ref={deleteButton}
            type="button"
            className="button-quiet"
            disabled={saving}
            onClick={() => {
              setConfirming(true);
            }}
          >
            Delete
          </button>
        </div>
      )}
      {!confirming ? null : (
        <DeleteQuestion
          onConfirm={() => {
            setConfirming(false);
            void remove(comment.id);
          }}
          onCancel={() => {
            setConfirming(false);
            deleteButton.current?.focus();
          }}
        />
      )}
    </li>
  );
}

/**
 * An issue's thread (UC-64): its comments in the order they were written, each with its device, an agent device's
 * marked, its time, whether it was edited, and its text rendered as a note's Markdown is (FR-IS-13); a box to write
 * another (steps 2 and 3), its refusal said under it (AF-01); and each comment this device may change edited or deleted,
 * the deletion once confirmed (step 4). What other devices wrote or changed shows after each sync.
 */
export function IssueThread({ store, issueId }: { store: StoreApi<CommentsState>; issueId: string }) {
  const available = useStore(store, (state) => state.available);
  const comments = useStore(store, (state) => state.comments);
  const saving = useStore(store, (state) => state.saving);
  const problem = useStore(store, (state) => state.problem);
  const add = useStore(store, (state) => state.add);
  const [writing, setWriting] = useState('');

  useEffect(() => {
    void store.getState().open(issueId);
    return () => {
      store.getState().close();
    };
  }, [store, issueId]);

  if (!available) {
    return null;
  }
  return (
    <section aria-label="Comments" className="task-detail-section">
      <h3>Comments</h3>
      {problem?.of === 'thread' ? <p role="alert">{problem.message}</p> : null}
      {comments === null ? null : comments.length === 0 ? (
        <p className="state-note">No comments yet.</p>
      ) : (
        <ol aria-label="Thread" className="issue-comments">
          {comments.map((comment) => (
            <CommentItem key={comment.id} store={store} comment={comment} />
          ))}
        </ol>
      )}
      <form
        aria-label="Write a comment"
        className="issue-comment-form"
        onSubmit={(event) => {
          event.preventDefault();
          void add(writing).then((done) => {
            if (done) {
              setWriting('');
            }
          });
        }}
      >
        <CommentBox
          label="New comment"
          value={writing}
          error={problem?.of === 'new' ? problem.message : undefined}
          onChange={setWriting}
        />
        <button type="submit" disabled={saving}>
          Comment
        </button>
      </form>
    </section>
  );
}

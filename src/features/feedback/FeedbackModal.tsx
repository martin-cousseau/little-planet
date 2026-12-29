'use client';

import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { useVisualViewportInset } from '@/hud/useVisualViewportInset';
import { ICON_BUTTON } from '../shared/ui';
import {
  collectBrowserContext,
  submitFeedback,
  type FeedbackSubmitResult,
} from './feedbackClient';
import {
  FEEDBACK_DESCRIPTION_MAX,
  FEEDBACK_DESCRIPTION_MIN,
  FEEDBACK_TITLE_MAX,
  FEEDBACK_TITLE_MIN,
  feedbackInputSchema,
  type FeedbackCategory,
  type FeedbackContext,
  type FeedbackInput,
} from './schema';

export interface FeedbackModalProps {
  open: boolean;
  onClose: () => void;
  /** Optional active hub identifier (e.g. "sunlit-conservatory"). */
  hubId?: string;
  /** Optional app version string shown in triage context. */
  appVersion?: string;
  /** Optional initial category tab. Defaults to "bug". */
  initialCategory?: FeedbackCategory;
  /** Optional override for submitting feedback (useful for tests/stories). */
  onSubmitFeedback?: (input: FeedbackInput) => Promise<FeedbackSubmitResult>;
}

const CATEGORY_OPTIONS: readonly {
  id: FeedbackCategory;
  label: string;
  placeholder: string;
}[] = [
  {
    id: 'bug',
    label: 'Bug',
    placeholder: 'e.g. Avatar clips through the conservatory bench',
  },
  {
    id: 'feature',
    label: 'Feature',
    placeholder: 'e.g. Add weekly mood trend graph to Life Hub',
  },
  {
    id: 'polish',
    label: 'Polish',
    placeholder: 'e.g. Soften chat bubble spacing on small phones',
  },
];

function CategoryIcon({ category }: { category: FeedbackCategory }) {
  if (category === 'bug') {
    return (
      <svg
        width="14"
        height="14"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M8 7a4 4 0 0 1 8 0v1H8V7Z" />
        <rect x="7" y="8" width="10" height="11" rx="5" />
        <path d="M12 8v11M4 11h3M17 11h3M4 16h3.5M16.5 16H20M5 6l2.5 2M19 6l-2.5 2" />
      </svg>
    );
  }
  if (category === 'feature') {
    return (
      <svg
        width="14"
        height="14"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M12 3l2.2 5.3L19.5 10l-5.3 2.2L12 17.5l-2.2-5.3L4.5 10l5.3-1.7L12 3Z" />
        <path d="M18.5 15.5l.9 2.1 2.1.9-2.1.9-.9 2.1-.9-2.1-2.1-.9 2.1-.9.9-2.1Z" />
      </svg>
    );
  }
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4 20L15 9" />
      <path d="M15 4l1.2 2.8L19 8l-2.8 1.2L15 12l-1.2-2.8L11 8l2.8-1.2L15 4Z" />
      <path d="M19 14l.7 1.3L21 16l-1.3.7L19 18l-.7-1.3L17 16l1.3-.7L19 14Z" />
    </svg>
  );
}

function CloseIcon() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M18 6L6 18M6 6l12 12" />
    </svg>
  );
}

function CheckCircleIcon() {
  return (
    <svg
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M8.5 12.5l2.3 2.3 4.7-5.1" />
    </svg>
  );
}

function ExternalLinkIcon() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M14 5h5v5" />
      <path d="M10 14L19 5" />
      <path d="M19 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h4" />
    </svg>
  );
}

export function formatContextSummary(context: FeedbackContext): string {
  const parts: string[] = [];
  if (context.pathname) parts.push(context.pathname);
  if (context.viewport) parts.push(context.viewport.replace('x', '×'));
  if (context.hubId) parts.push(context.hubId);
  if (context.appVersion) parts.push(`v${context.appVersion.replace(/^v/i, '')}`);
  return parts.join(' · ');
}

export function FeedbackModal({
  open,
  onClose,
  hubId,
  appVersion,
  initialCategory = 'bug',
  onSubmitFeedback = submitFeedback,
}: FeedbackModalProps) {
  const headingId = useId();
  const titleInputId = useId();
  const detailsInputId = useId();
  const titleRef = useRef<HTMLInputElement | null>(null);
  const keyboardInset = useVisualViewportInset(open);

  const [category, setCategory] = useState<FeedbackCategory>(initialCategory);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<
    Partial<Record<'category' | 'title' | 'description', string>>
  >({});
  const [notConfigured, setNotConfigured] = useState(false);
  const [createdIssue, setCreatedIssue] = useState<{ identifier: string; url: string } | null>(
    null,
  );
  const [context, setContext] = useState<FeedbackContext>(() =>
    collectBrowserContext({ hubId, appVersion }),
  );

  useEffect(() => {
    if (!open) return;
    const focusAndSync = () => {
      setContext(collectBrowserContext({ hubId, appVersion }));
      try {
        titleRef.current?.focus({ preventScroll: true });
      } catch {
        // Ignore focus errors in detached or restricted environments.
      }
    };
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      const frame = window.requestAnimationFrame(focusAndSync);
      return () => window.cancelAnimationFrame(frame);
    }
    focusAndSync();
  }, [open, hubId, appVersion]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !submitting) {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, submitting, onClose]);

  const activeCategory = useMemo(
    () => CATEGORY_OPTIONS.find((item) => item.id === category) ?? CATEGORY_OPTIONS[0]!,
    [category],
  );
  const contextSummary = useMemo(() => formatContextSummary(context), [context]);

  if (!open) return null;

  const trimmedTitleLen = title.trim().length;
  const trimmedDescLen = description.trim().length;
  const canSubmit =
    !submitting &&
    !notConfigured &&
    trimmedTitleLen >= FEEDBACK_TITLE_MIN &&
    trimmedDescLen >= FEEDBACK_DESCRIPTION_MIN;

  function resetDraft() {
    setTitle('');
    setDescription('');
    setErrorMessage(null);
    setFieldErrors({});
    setCreatedIssue(null);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting || notConfigured) return;

    const latestContext = collectBrowserContext({ hubId, appVersion });
    setContext(latestContext);

    const candidate: FeedbackInput = {
      category,
      title,
      description,
      ...(Object.keys(latestContext).length > 0 ? { context: latestContext } : {}),
    };

    const parsed = feedbackInputSchema.safeParse(candidate);
    if (!parsed.success) {
      const nextErrors: Partial<Record<'category' | 'title' | 'description', string>> = {};
      for (const issue of parsed.error.issues) {
        const key = issue.path[0];
        if ((key === 'category' || key === 'title' || key === 'description') && !nextErrors[key]) {
          nextErrors[key] = issue.message;
        }
      }
      setFieldErrors(nextErrors);
      setErrorMessage(parsed.error.issues[0]?.message ?? 'Please check your submission.');
      return;
    }

    setSubmitting(true);
    setErrorMessage(null);
    setFieldErrors({});

    const result = await onSubmitFeedback(parsed.data);
    setSubmitting(false);

    if (result.ok) {
      setCreatedIssue({ identifier: result.identifier, url: result.url });
      return;
    }

    if (result.code === 'FEEDBACK_NOT_CONFIGURED') {
      setNotConfigured(true);
    }
    if (result.fieldErrors) {
      setFieldErrors(result.fieldErrors);
    }
    setErrorMessage(result.message);
  }

  return (
    <div
      className="pointer-events-auto fixed inset-0 z-50 flex items-center justify-center p-4"
      data-keyboard-inset={keyboardInset > 0 ? keyboardInset : undefined}
      style={{
        paddingTop: 'calc(var(--safe-top) + 16px)',
        paddingBottom: 'calc(max(var(--safe-bottom), var(--vv-inset-bottom, 0px)) + 16px)',
        paddingLeft: 'calc(var(--safe-left) + 16px)',
        paddingRight: 'calc(var(--safe-right) + 16px)',
      }}
      role="presentation"
    >
      <div
        className="fixed inset-0 bg-[#1a1310]/55"
        aria-hidden="true"
        onClick={() => {
          if (!submitting) onClose();
        }}
      />

      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
        className="lp-glass-panel lp-arrive relative z-10 max-h-[calc(100dvh-2rem)] w-full max-w-md overflow-y-auto overscroll-contain rounded-2xl p-5 select-text"
        style={{
          maxHeight:
            'min(100%, calc(100dvh - var(--safe-top) - max(var(--safe-bottom), var(--vv-inset-bottom, 0px)) - 32px))',
        }}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2
              id={headingId}
              className="text-base font-semibold tracking-tight text-[var(--lp-glass-ink)]"
            >
              Send Feedback
            </h2>
            <p className="mt-0.5 text-xs text-[var(--lp-glass-muted)]">
              Report a bug, suggest a feature, or flag rough edges.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            aria-label="Close feedback dialog"
            className={ICON_BUTTON}
          >
            <CloseIcon />
          </button>
        </div>

        {createdIssue ? (
          <div className="mt-5 space-y-4">
            <div className="rounded-xl border border-[var(--lp-glass-border)] bg-[var(--lp-glass-wash)] p-4">
              <div className="flex items-center gap-2.5 text-[var(--lp-live)]">
                <CheckCircleIcon />
                <span className="text-sm font-semibold">Issue logged for triage</span>
              </div>
              <p className="mt-2 text-xs leading-relaxed text-[var(--lp-glass-muted)]">
                Thanks for helping shape Little Planet. Your report was filed as{' '}
                <span className="lp-tabular font-mono font-semibold text-[var(--lp-glass-ink)]">
                  {createdIssue.identifier}
                </span>
                .
              </p>
              <a
                href={createdIssue.url}
                target="_blank"
                rel="noopener noreferrer"
                className="lp-glass-pill mt-3 inline-flex min-h-11 items-center gap-1.5 rounded-full px-3.5 py-2 text-xs font-medium text-[var(--lp-glass-ink)] hover:bg-[var(--lp-glass-bg-hover)] sm:min-h-9"
              >
                <span>Open {createdIssue.identifier} in Linear</span>
                <ExternalLinkIcon />
              </a>
            </div>

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={resetDraft}
                className="lp-glass-pill inline-flex min-h-11 items-center justify-center rounded-full px-4 py-2 text-xs font-medium text-[var(--lp-glass-muted)] hover:bg-[var(--lp-glass-bg-hover)] hover:text-[var(--lp-glass-ink)] sm:min-h-9"
              >
                Send another
              </button>
              <button
                type="button"
                onClick={() => {
                  resetDraft();
                  onClose();
                }}
                className="inline-flex min-h-11 items-center justify-center rounded-full bg-[var(--lp-accent-honey)] px-4 py-2 text-xs font-semibold text-[var(--lp-espresso)] transition-opacity hover:opacity-95 sm:min-h-9"
              >
                Done
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="mt-4 space-y-3.5" noValidate>
            <div
              role="radiogroup"
              aria-label="Feedback category"
              className="grid grid-cols-3 gap-1.5 rounded-full border border-[var(--lp-glass-border)] bg-black/20 p-1"
            >
              {CATEGORY_OPTIONS.map((option) => {
                const selected = option.id === category;
                return (
                  <button
                    key={option.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    disabled={submitting || notConfigured}
                    onClick={() => setCategory(option.id)}
                    className={[
                      'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition-colors sm:min-h-9',
                      selected
                        ? 'bg-[var(--lp-accent-honey)] text-[var(--lp-espresso)] shadow-xs'
                        : 'text-[var(--lp-glass-muted)] hover:bg-[var(--lp-glass-wash)] hover:text-[var(--lp-glass-ink)]',
                      'disabled:opacity-50',
                    ].join(' ')}
                  >
                    <CategoryIcon category={option.id} />
                    <span>{option.label}</span>
                  </button>
                );
              })}
            </div>

            <div>
              <div className="flex items-center justify-between">
                <label
                  htmlFor={titleInputId}
                  className="text-xs font-medium text-[var(--lp-glass-ink)]"
                >
                  Title
                </label>
                <span className="lp-tabular text-[11px] text-[var(--lp-glass-muted)]">
                  {trimmedTitleLen}/{FEEDBACK_TITLE_MAX}
                </span>
              </div>
              <input
                ref={titleRef}
                id={titleInputId}
                type="text"
                value={title}
                maxLength={FEEDBACK_TITLE_MAX}
                disabled={submitting || notConfigured}
                placeholder={activeCategory.placeholder}
                onChange={(event) => {
                  setTitle(event.target.value);
                  if (fieldErrors.title) {
                    setFieldErrors((prev) => ({ ...prev, title: undefined }));
                  }
                }}
                className="mt-1 w-full rounded-xl border border-[var(--lp-glass-border)] bg-black/25 px-3 py-2 text-base sm:text-sm text-[var(--lp-glass-ink)] placeholder:text-[var(--lp-glass-muted)]/60 focus:border-[var(--lp-glass-border-focus)] focus:outline-none disabled:opacity-50"
              />
              {fieldErrors.title ? (
                <p className="mt-1 text-[11px] text-amber-300" role="alert">
                  {fieldErrors.title}
                </p>
              ) : null}
            </div>

            <div>
              <div className="flex items-center justify-between">
                <label
                  htmlFor={detailsInputId}
                  className="text-xs font-medium text-[var(--lp-glass-ink)]"
                >
                  Details
                </label>
                <span className="lp-tabular text-[11px] text-[var(--lp-glass-muted)]">
                  {trimmedDescLen}/{FEEDBACK_DESCRIPTION_MAX}
                </span>
              </div>
              <textarea
                id={detailsInputId}
                rows={4}
                value={description}
                maxLength={FEEDBACK_DESCRIPTION_MAX}
                disabled={submitting || notConfigured}
                placeholder="What happened, what did you expect, or how should it feel?"
                onChange={(event) => {
                  setDescription(event.target.value);
                  if (fieldErrors.description) {
                    setFieldErrors((prev) => ({ ...prev, description: undefined }));
                  }
                }}
                className="mt-1 w-full resize-none rounded-xl border border-[var(--lp-glass-border)] bg-black/25 px-3 py-2 text-base sm:text-sm text-[var(--lp-glass-ink)] placeholder:text-[var(--lp-glass-muted)]/60 focus:border-[var(--lp-glass-border-focus)] focus:outline-none disabled:opacity-50"
              />
              {fieldErrors.description ? (
                <p className="mt-1 text-[11px] text-amber-300" role="alert">
                  {fieldErrors.description}
                </p>
              ) : null}
            </div>

            {contextSummary ? (
              <div className="rounded-xl border border-[var(--lp-glass-border)] bg-[var(--lp-glass-wash)] px-3 py-2">
                <p className="text-[11px] font-medium text-[var(--lp-glass-muted)]">
                  Attached context (route &amp; viewport only)
                </p>
                <p className="lp-tabular mt-0.5 truncate font-mono text-[11px] text-[var(--lp-glass-ink)]">
                  {contextSummary}
                </p>
              </div>
            ) : null}

            {notConfigured ? (
              <div
                role="status"
                className="rounded-xl border border-amber-300/30 bg-amber-950/35 px-3 py-2.5 text-xs text-amber-100"
              >
                {errorMessage || 'Issue tracker feedback is not configured on this deployment.'}
              </div>
            ) : errorMessage ? (
              <div
                role="alert"
                className="rounded-xl border border-rose-300/30 bg-rose-950/40 px-3 py-2 text-xs text-rose-100"
              >
                {errorMessage}
              </div>
            ) : null}

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={onClose}
                disabled={submitting}
                className="lp-glass-pill inline-flex min-h-11 items-center justify-center rounded-full px-4 py-2 text-xs font-medium text-[var(--lp-glass-muted)] hover:bg-[var(--lp-glass-bg-hover)] hover:text-[var(--lp-glass-ink)] disabled:opacity-50 sm:min-h-9"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={!canSubmit}
                className="inline-flex min-h-11 items-center justify-center gap-2 rounded-full bg-[var(--lp-accent-honey)] px-4 py-2 text-xs font-semibold text-[var(--lp-espresso)] transition-opacity hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-45 sm:min-h-9"
              >
                {submitting ? (
                  <>
                    <span
                      className="h-3 w-3 animate-spin rounded-full border-2 border-[var(--lp-espresso)]/30 border-t-[var(--lp-espresso)]"
                      aria-hidden="true"
                    />
                    <span>Sending…</span>
                  </>
                ) : (
                  <span>Submit</span>
                )}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

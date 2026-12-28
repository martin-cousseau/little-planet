'use client';

import { useState, type ButtonHTMLAttributes, type ReactNode } from 'react';

type Tone = 'primary' | 'done' | 'quiet' | 'danger';

const TONES: Record<Tone, string> = {
  primary: 'bg-[#F59E0B] text-[#14100E] hover:bg-[#FBB03B]',
  done: 'bg-[#34D399] text-[#14100E] hover:bg-[#5BE0AF]',
  quiet: 'bg-[#2A201B] text-[#FAF5EE] hover:bg-[#382B25]',
  danger: 'bg-[#4A1F1B] text-[#FFC9C0] hover:bg-[#5E2822]',
};

export const CARD = 'rounded-2xl border border-[rgba(255,246,232,0.08)] bg-[#1D1613]';
export const MUTED = 'text-[#BBAA9C]';
/** At least 16px, or iOS zooms into a focused field. */
export const FIELD =
  'w-full select-text rounded-xl border border-[rgba(255,246,232,0.14)] bg-[#14100E] px-3 text-base text-[#FAF5EE] placeholder:text-[#8F7F73]';

export function Button({
  tone = 'quiet',
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { tone?: Tone }) {
  return (
    <button
      type="button"
      className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-xl px-4 text-[15px] font-semibold transition-colors disabled:opacity-45 ${TONES[tone]} ${className}`}
      {...props}
    />
  );
}

export const ICON_BUTTON =
  'inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-[#D9CCC0] transition-colors hover:bg-[#2A201B] disabled:opacity-30';

export function IconButton({
  label,
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={`${ICON_BUTTON} ${className}`}
      {...props}
    />
  );
}

export function Label({ text, children }: { text: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className={`mb-1 block text-sm ${MUTED}`}>{text}</span>
      {children}
    </label>
  );
}

/** Asks in place before it acts. */
export function ConfirmButton({
  label,
  question,
  confirmLabel = 'Delete',
  onConfirm,
}: {
  label: ReactNode;
  question: string;
  confirmLabel?: string;
  onConfirm: () => void;
}) {
  const [asking, setAsking] = useState(false);
  if (!asking) return <Button onClick={() => setAsking(true)}>{label}</Button>;
  return (
    <div role="group" aria-label={question} className="flex flex-wrap items-center gap-2">
      <p className="mr-1 text-sm">{question}</p>
      <Button autoFocus onClick={() => setAsking(false)}>
        Keep
      </Button>
      <Button
        tone="danger"
        onClick={() => {
          setAsking(false);
          onConfirm();
        }}
      >
        {confirmLabel}
      </Button>
    </div>
  );
}

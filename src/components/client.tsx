"use client";

import { useActionState, useEffect, useRef, useState, type ReactNode } from "react";
import { useFormStatus } from "react-dom";
import type { ActionState } from "@/app/actions";

/** A form bound to a server action, with pending state and an inline result message. */
export function ActionForm({
  action,
  children,
  className,
  success,
  resetOnSuccess,
}: {
  action: (prev: ActionState, fd: FormData) => Promise<ActionState>;
  children: ReactNode;
  className?: string;
  success?: string;
  resetOnSuccess?: boolean;
}) {
  const [state, formAction] = useActionState(action, undefined);
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state?.ok && resetOnSuccess) ref.current?.reset();
  }, [state, resetOnSuccess]);
  return (
    <form ref={ref} action={formAction} className={className ?? "stack"}>
      {children}
      {state?.error && (
        <div className="notice notice-bad" role="alert">
          {state.error}
        </div>
      )}
      {state?.ok && (state.message || success) && (
        <div className="notice notice-ok" role="status">
          {state.message || success}
        </div>
      )}
      {state?.secret && <SecretReveal label={state.secretLabel ?? "Secret"} value={state.secret} />}
    </form>
  );
}

export function Submit({ children, className = "btn btn-primary", pendingText, disabled }: { children: ReactNode; className?: string; pendingText?: string; disabled?: boolean }) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" className={className} disabled={pending || disabled} aria-busy={pending}>
      {pending ? (pendingText ?? "Working…") : children}
    </button>
  );
}

/** Submit button that asks for confirmation first (destructive actions). */
export function ConfirmSubmit({ children, message, className = "btn btn-danger btn-sm" }: { children: ReactNode; message: string; className?: string }) {
  const { pending } = useFormStatus();
  const [armed, setArmed] = useState(false);
  if (!armed)
    return (
      <button type="button" className={className} onClick={() => setArmed(true)}>
        {children}
      </button>
    );
  return (
    <span className="row">
      <span className="small muted">{message}</span>
      <button type="submit" className="btn btn-danger btn-sm" disabled={pending}>
        {pending ? "Working…" : "Confirm"}
      </button>
      <button type="button" className="btn btn-ghost btn-sm" onClick={() => setArmed(false)}>
        Cancel
      </button>
    </span>
  );
}

export function CopyButton({ value, label = "Copy", className = "btn btn-ghost btn-sm copy" }: { value: string; label?: string; className?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className={className}
      onClick={async () => {
        await navigator.clipboard.writeText(value);
        setDone(true);
        setTimeout(() => setDone(false), 1500);
      }}
    >
      {done ? "Copied" : label}
    </button>
  );
}

export function CodeBlock({ code, copy = true }: { code: string; copy?: boolean }) {
  return (
    <div className="code-wrap">
      <pre className="code">
        <code>{code}</code>
      </pre>
      {copy && <CopyButton value={code} />}
    </div>
  );
}

function SecretReveal({ label, value }: { label: string; value: string }) {
  return (
    <div className="notice notice-warn stack" style={{ ["--gap" as string]: "8px" }}>
      <strong>{label}: shown once</strong>
      <span className="small">Copy it now. Uptime stores only a hash and cannot show it again.</span>
      <CodeBlock code={value} />
    </div>
  );
}

export function NavToggle() {
  return (
    <button
      type="button"
      className="btn btn-ghost btn-sm"
      onClick={() => {
        const shell = document.querySelector(".shell");
        if (shell) shell.toggleAttribute("data-nav-open");
      }}
    >
      Menu
    </button>
  );
}

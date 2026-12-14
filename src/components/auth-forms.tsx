"use client";

import { ViewIcon, ViewOffIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import Link from "next/link";
import { useState } from "react";
import { signInAction, signUpAction } from "@/app/actions";
import { ActionForm, Submit } from "./client";

function PasswordInput(props: { autoComplete: string; minLength?: number }) {
  const [shown, setShown] = useState(false);
  return (
    <div className="password">
      {/* spellCheck off: some browsers send visible text to a spelling service. */}
      <input id="password" name="password" type={shown ? "text" : "password"} className="input" autoCapitalize="none" spellCheck={false} required {...props} />
      <button type="button" aria-label="Show password" aria-pressed={shown} title={shown ? "Hide password" : "Show password"} onClick={() => setShown(!shown)}>
        <HugeiconsIcon icon={shown ? ViewOffIcon : ViewIcon} size={18} aria-hidden />
      </button>
    </div>
  );
}

export function SignInForm({ next, canSignUp }: { next?: string; canSignUp: boolean }) {
  return (
    <ActionForm action={signInAction}>
      <input type="hidden" name="next" value={next ?? ""} />
      <div className="field">
        <label htmlFor="email">Email</label>
        <input id="email" name="email" type="email" className="input" autoComplete="email" required autoFocus />
      </div>
      <div className="field">
        <label htmlFor="password">Password</label>
        <PasswordInput autoComplete="current-password" />
      </div>
      <Submit pendingText="Signing in…">Sign in</Submit>
      <p className="small muted">
        {canSignUp ? <>No account? <Link className="link" href="/signup">Create one</Link></> : "No account, or forgot your password? Ask the person who runs this server."}
      </p>
    </ActionForm>
  );
}

export function SignUpForm() {
  return (
    <ActionForm action={signUpAction}>
      <div className="field">
        <label htmlFor="name">Name</label>
        <input id="name" name="name" className="input" autoComplete="name" />
      </div>
      <div className="field">
        <label htmlFor="email">Email</label>
        <input id="email" name="email" type="email" className="input" autoComplete="email" required autoFocus />
      </div>
      <div className="field">
        <label htmlFor="password">Password</label>
        <PasswordInput autoComplete="new-password" minLength={10} />
        <span className="hint">At least 10 characters.</span>
      </div>
      <Submit pendingText="Creating account…">Create account</Submit>
      <p className="small muted">
        Already have an account? <Link className="link" href="/login">Sign in</Link>
      </p>
    </ActionForm>
  );
}

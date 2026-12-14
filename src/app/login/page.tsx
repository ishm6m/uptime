import Link from "next/link";
import { redirect } from "next/navigation";
import { SignInForm } from "@/components/auth-forms";
import { signupState } from "@/lib/auth";
import { currentUser } from "@/lib/session";

export const metadata = { title: "Sign in" };

export default async function Login({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  if (await currentUser()) redirect("/app");
  const state = await signupState();
  if (state === "first") redirect("/signup");
  const { next } = await searchParams;
  return (
    <div className="auth">
      <div className="auth-card">
        <Link href="/" className="brand">
          <span className="brand-mark" /> Uptime
        </Link>
        <div className="stack" style={{ ["--gap" as string]: "6px" }}>
          <h1>Sign in</h1>
          <p className="muted">Your apps, and what is happening to them.</p>
        </div>
        <SignInForm next={next} canSignUp={state === "open"} />
      </div>
    </div>
  );
}

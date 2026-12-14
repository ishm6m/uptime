import Link from "next/link";
import { redirect } from "next/navigation";
import { SignUpForm } from "@/components/auth-forms";
import { signupState } from "@/lib/auth";
import { currentUser } from "@/lib/session";

export const metadata = { title: "Create account" };

export default async function Signup() {
  if (await currentUser()) redirect("/app");
  const state = await signupState();
  if (state === "closed") redirect("/login");
  return (
    <div className="auth">
      <div className="auth-card">
        <Link href="/" className="brand">
          <span className="brand-mark" /> Uptime
        </Link>
        <div className="stack" style={{ ["--gap" as string]: "6px" }}>
          <h1>{state === "first" ? "Create the first account" : "Create your account"}</h1>
          <p className="muted">{state === "first" ? "It is stored on this server. Sign-up closes afterwards unless the operator opens it." : "It is stored on this server."}</p>
        </div>
        <SignUpForm />
      </div>
    </div>
  );
}

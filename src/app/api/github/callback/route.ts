import { redirect } from "next/navigation";
import { finishGithubConnect } from "@/lib/integrations/github-app";
import { githubFlowCookie, requireUser, setGithubFlowCookie } from "@/lib/session";

export async function GET(req: Request) {
  const user = await requireUser();
  const next = await finishGithubConnect(new URL(req.url).searchParams, await githubFlowCookie(), user.id);
  await setGithubFlowCookie(next.cookie);
  redirect(next.url);
}

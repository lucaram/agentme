import { AuthForm } from "../AuthForm";
import { signIn } from "../actions";
import { DeviceSignIn } from "../DeviceSignIn";
import { safeNext } from "@/lib/next-path";
import { demoPasswords } from "@/lib/signin/passwords";

export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  const { next, reason } = await searchParams;
  const params = await searchParams;
  return <>{reason === "business-access" && <p className="mx-auto mt-6 max-w-md rounded-xl border border-border p-4 text-sm" role="status">Your business access has ended or your work session has expired. Log in to your personal account to continue.</p>}<AuthForm mode="login" action={signIn} next={typeof next === "string" ? next : undefined} passwords={demoPasswords() ? "open" : "folded"} device={<DeviceSignIn next={safeNext(next)} signedOut={params["signed-out"] === "1"} forgot={typeof params.forgot === "string" && /^[0-9a-f-]{36}$/i.test(params.forgot) ? params.forgot : null} />} /></>;
}

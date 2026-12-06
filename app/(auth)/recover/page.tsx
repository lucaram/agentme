import Link from "next/link";
import { RecoverAccount } from "../RecoverAccount";

/** Every device lost: back in with a trusted person (a backed-up passkey signs in from the sign-in page). */
export default function RecoverPage() {
  return (
    <main className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center gap-6 px-6 py-16">
      <h1 className="text-2xl font-semibold">Get back into AGENTME</h1>
      <RecoverAccount />
      <p className="text-sm text-muted"><Link className="text-accent underline" href="/login">Back to sign in</Link></p>
    </main>
  );
}

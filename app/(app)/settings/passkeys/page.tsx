import { redirect } from "next/navigation";

/** Passkeys are now in Settings → Orders & payments ("Approving orders"). */
export default function PasskeysPage() {
  redirect("/settings/orders#passkeys");
}

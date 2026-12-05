import { redirect } from "next/navigation";

/** Approving orders (passkeys) is now in Settings → Orders & payments (a card on the Settings page). */
export default function Page() {
  redirect("/settings#passkeys");
}

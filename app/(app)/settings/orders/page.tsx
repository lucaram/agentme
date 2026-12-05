import { redirect } from "next/navigation";

/** Orders & payments is now in Settings → Orders & payments (a card on the Settings page). */
export default function Page() {
  redirect("/settings#orders-payments");
}

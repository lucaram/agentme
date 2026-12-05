import { redirect } from "next/navigation";

/** Delivery addresses is now in Settings → Orders & payments (a card on the Settings page). */
export default function Page() {
  redirect("/settings#addresses");
}

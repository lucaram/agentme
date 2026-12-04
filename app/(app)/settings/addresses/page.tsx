import { redirect } from "next/navigation";

/** Addresses (and offers) are now in Settings → Orders & payments. */
export default function AddressesPage() {
  redirect("/settings/orders#addresses");
}

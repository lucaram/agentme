"use client";

import { useRef } from "react";
import { confirmFaceId } from "@/lib/client/face-id";
import { faceIdNeededAction } from "@/app/(app)/face-id-actions";

/** "Delete everything": Face ID first (when the account has it), then the form is sent. */
export function DeleteAccountForm({ action, handle }: { action: (form: FormData) => Promise<void>; handle: string }) {
  const form = useRef<HTMLFormElement>(null);
  const confirmed = useRef(false);
  return (
    <form ref={form} action={action} className="flex flex-wrap gap-2"
      onSubmit={async (event) => {
        if (confirmed.current) return;
        event.preventDefault();
        if ((await faceIdNeededAction()) && !(await confirmFaceId())) return;
        confirmed.current = true;
        form.current?.requestSubmit();
      }}>
      <input className="input max-w-xs" name="confirm" placeholder={`Type ${handle} to confirm`} aria-label="Confirm handle" />
      <button className="btn-danger">Delete everything</button>
    </form>
  );
}

import { AuthForm } from "../AuthForm";
import { signUp } from "../actions";
import { DeviceSignUp } from "../DeviceSignUp";
import { demoPasswords } from "@/lib/signin/passwords";

export default async function SignupPage({ searchParams }: PageProps<"/signup">) {
  const { next } = await searchParams;
  // Face ID only; an email and password just for demo accounts on a development computer.
  return <AuthForm mode="signup" action={signUp} next={typeof next === "string" ? next : undefined} passwords={demoPasswords() ? "open" : "none"} device={<DeviceSignUp next={typeof next === "string" ? next : undefined} />} />;
}

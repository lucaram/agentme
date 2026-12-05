import { AuthForm } from "../AuthForm";
import { signUp } from "../actions";
import { DeviceSignUp } from "../DeviceSignUp";

export default async function SignupPage({ searchParams }: PageProps<"/signup">) {
  const { next } = await searchParams;
  return <AuthForm mode="signup" action={signUp} next={typeof next === "string" ? next : undefined} device={<DeviceSignUp next={typeof next === "string" ? next : undefined} />} />;
}

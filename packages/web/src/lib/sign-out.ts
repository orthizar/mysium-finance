"use server";
import { signOut } from "@/auth";

/** Ends this app's session (not the identity provider's). A server action: Next refuses it from another origin. */
export async function endSession() {
  await signOut({ redirectTo: "/signin" });
}

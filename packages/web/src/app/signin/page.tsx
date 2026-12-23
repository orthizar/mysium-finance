import { signIn } from "@/auth";

export const metadata = { title: "Sign in" };

export default async function SignIn({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  return (
    <div className="mx-auto mt-24 max-w-sm rounded-xl border border-border bg-card p-6 text-center">
      <span aria-hidden className="mx-auto mb-4 block size-12 bg-brand [mask:url(/brand/mysium-mask.png)_center/contain_no-repeat]" />
      <h1 className="text-xl font-semibold">Mysium Finance</h1>
      {error && <p role="alert" className="mt-3 text-sm text-critical-ink">Sign-in failed or this account has no access.</p>}
      <form
        className="mt-6"
        action={async () => {
          "use server";
          await signIn("oidc", { redirectTo: "/" });
        }}
      >
        <button className="min-h-11 w-full rounded-lg bg-primary px-4 font-medium text-primary-foreground">{`Sign in with ${process.env.OIDC_NAME ?? "your account"}`}</button>
      </form>
    </div>
  );
}

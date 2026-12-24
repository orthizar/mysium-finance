import { signIn } from "@/auth";
import { buttonClass } from "@/components/ui/button";
import { Section } from "@/components/ui/section";

export const metadata = { title: "Sign in" };

export default async function SignIn({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  return (
    <div className="flex min-h-[80dvh] items-center justify-center">
      <Section className="w-full max-w-sm space-y-4 text-center">
        <span aria-hidden className="mx-auto mt-2 block size-12 bg-brand [mask:url(/brand/mysium-mask.png)_center/contain_no-repeat]" />
        <h1 translate="no" className="text-2xl font-semibold tracking-tight">
          Mysium Finance
        </h1>
        {error && (
          <p role="alert" className="text-sm text-critical-ink">
            Sign-in failed or this account has no access.
          </p>
        )}
        <form
          action={async () => {
            "use server";
            await signIn("oidc", { redirectTo: "/" });
          }}
        >
          <button className={buttonClass({ variant: "primary", className: "w-full" })}>{`Sign in with ${process.env.OIDC_NAME ?? "your account"}`}</button>
        </form>
      </Section>
    </div>
  );
}

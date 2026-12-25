import { Suspense } from "react";
import { InsightsNav } from "@/components/insights-nav";

export default function InsightsLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="space-y-4">
      <Suspense fallback={<div className="min-h-11" />}>
        <InsightsNav />
      </Suspense>
      {children}
    </div>
  );
}

"use client";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetActions } from "@/components/ui/sheet";
import { Uploader } from "./uploader";

/** The one Upload button, in the header or the sidebar: it opens the upload sheet wherever one is. */
export function UploadButton({ className, children }: { className?: string; children?: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const [mappings, setMappings] = useState<{ name: string; currency?: string }[]>([]);
  const [used, setUsed] = useState(false);

  async function show() {
    setOpen(true);
    setUsed(true);
    // Uploading works without the mappings, so a failure only hides the choice.
    const r = await fetch("/api/v1/csv-mappings", { redirect: "manual" }).catch(() => null);
    if (r?.ok) setMappings(((await r.json()) as { mappings: { name: string; currency?: string }[] }).mappings);
  }

  return (
    <>
      <Button variant="primary" className={className} aria-haspopup="dialog" onClick={show}>
        {children}
        Upload
      </Button>
      {/* Both stay once opened: closing returns focus here, and a running upload keeps its result. */}
      <Sheet open={open} onClose={() => setOpen(false)} title="Upload documents">
        {used && <Uploader mappings={mappings} onNavigate={() => setOpen(false)} onProblem={() => setOpen(true)} />}
        <SheetActions>
          <Button onClick={() => setOpen(false)}>Close</Button>
        </SheetActions>
      </Sheet>
    </>
  );
}

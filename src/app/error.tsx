"use client";

import { useEffect } from "react";

export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error("[ui] page error", error);
  }, [error]);
  return (
    <div className="max-w-xl mx-auto py-16 text-center">
      <h1 className="text-[20px] font-semibold">Something went wrong on this page</h1>
      <p className="text-[12.5px] text-muted mt-2 leading-relaxed">
        The error was logged server-side. Retrying is safe — data-changing requests use idempotent keys.
      </p>
      <button type="button" onClick={() => reset()} className="mt-4 rounded-md border border-line bg-surface px-3 py-1.5 text-[12px] hover:border-faint cursor-pointer">
        Try again
      </button>
    </div>
  );
}

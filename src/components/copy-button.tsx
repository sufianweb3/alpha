"use client";

import { useState } from "react";
import { Check, Copy } from "lucide-react";

export function CopyButton({ text, label = "Copy", className = "" }: { text: string; label?: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className={`inline-flex items-center gap-1 rounded border border-line bg-elevated/60 px-2 py-1 text-[11px] text-muted hover:text-ink hover:border-faint transition-colors cursor-pointer ${className}`}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
          setTimeout(() => setCopied(false), 1400);
        } catch {
          setCopied(false);
        }
      }}
      title={`Copy ${label.toLowerCase()}`}
    >
      {copied ? <Check size={11} className="text-positive" /> : <Copy size={11} />}
      {copied ? "Copied" : label}
    </button>
  );
}

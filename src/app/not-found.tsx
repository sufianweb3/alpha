import Link from "next/link";
import { AlertTriangle } from "lucide-react";

export default function NotFound() {
  return (
    <div className="max-w-xl mx-auto py-16 text-center">
      <AlertTriangle size={22} className="mx-auto text-warning" />
      <h1 className="text-[20px] font-semibold mt-3">Page not found</h1>
      <p className="text-[12.5px] text-muted mt-2 leading-relaxed">
        The page, wallet or call you requested does not exist in this environment. If you followed a link to a wallet or token, it may not have been scanned or indexed yet.
      </p>
      <div className="mt-5 flex justify-center gap-2">
        <Link href="/" className="rounded-md border border-line bg-surface px-3 py-1.5 text-[12px] hover:border-faint">
          Back to Dashboard
        </Link>
        <Link href="/wallets" className="rounded-md border border-line bg-surface px-3 py-1.5 text-[12px] hover:border-faint">
          Open Wallet Explorer
        </Link>
      </div>
    </div>
  );
}

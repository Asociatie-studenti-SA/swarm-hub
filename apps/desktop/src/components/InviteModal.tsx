import { Check, Copy, KeyRound, Network, X } from "lucide-react";
import QRCode from "qrcode";
import { useEffect, useState } from "react";
import type { ApprovalPolicy, ConnectivityMode } from "../lib/types";

interface InviteModalProps {
  open: boolean;
  onClose: () => void;
  sessionName: string;
  inviteCode: string;
  reachableUrl: string;
  connectivityMode: ConnectivityMode;
  approvalPolicy: ApprovalPolicy;
  pin: string | null;
}

export function InviteModal({
  open,
  onClose,
  sessionName,
  inviteCode,
  reachableUrl,
  connectivityMode,
  approvalPolicy,
  pin
}: InviteModalProps) {
  const [qrSvg, setQrSvg] = useState("");
  const [copied, setCopied] = useState<"code" | "url" | null>(null);

  useEffect(() => {
    if (!open || !inviteCode) return;
    void QRCode.toString(inviteCode, {
      type: "svg",
      margin: 1,
      width: 196,
      color: { dark: "#e2e8f0", light: "#0d1322" }
    }).then(setQrSvg);
  }, [open, inviteCode]);

  if (!open) return null;

  const copy = async (which: "code" | "url", val: string) => {
    await navigator.clipboard.writeText(val);
    setCopied(which);
    setTimeout(() => setCopied(null), 1500);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs">
      <div className="w-full max-w-xl rounded-2xl border border-slate-800 bg-[#0d1322] p-6 shadow-2xl">
        <div className="flex items-start justify-between">
          <div>
            <h2 className="text-lg font-semibold text-white">Invite Worker Laptops</h2>
            <p className="text-xs text-slate-400">
              {sessionName} · Mode: <span className="text-cyan-300">{connectivityMode}</span>
            </p>
          </div>
          <button
            onClick={onClose}
            className="rounded-lg border border-slate-700 bg-slate-900 p-1.5 text-slate-400 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-5 grid gap-5 sm:grid-cols-[200px_1fr]">
          <div className="flex flex-col items-center justify-center rounded-xl border border-slate-800 bg-[#090d16] p-3">
            {qrSvg ? (
              <div className="overflow-hidden rounded-lg" dangerouslySetInnerHTML={{ __html: qrSvg }} />
            ) : (
              <div className="h-44 w-44 animate-pulse rounded-lg bg-slate-800" />
            )}
            <span className="mt-2 text-[11px] text-slate-400">Scan or paste invite code</span>
          </div>

          <div className="space-y-4">
            <div>
              <label className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Single-Click Invite Code
              </label>
              <div className="mt-1 flex items-center gap-2 rounded-xl border border-slate-800 bg-[#090d16] p-2.5">
                <code className="line-clamp-2 flex-1 break-all text-xs text-cyan-300">{inviteCode}</code>
                <button
                  onClick={() => void copy("code", inviteCode)}
                  className="shrink-0 rounded-lg bg-cyan-500/20 px-2.5 py-1.5 text-xs font-medium text-cyan-300 hover:bg-cyan-500/30"
                >
                  {copied === "code" ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                </button>
              </div>
            </div>

            <div>
              <label className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Reachable Hub URL
              </label>
              <div className="mt-1 flex items-center gap-2 rounded-xl border border-slate-800 bg-[#090d16] px-3 py-2">
                <Network className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                <code className="flex-1 truncate text-xs text-slate-200">{reachableUrl}</code>
                <button
                  onClick={() => void copy("url", reachableUrl)}
                  className="text-slate-400 hover:text-white"
                >
                  {copied === "url" ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                </button>
              </div>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-3 text-xs">
              <div className="flex items-center gap-2 font-semibold text-slate-200">
                <KeyRound className="h-3.5 w-3.5 text-amber-400" />
                <span>Security Policy: {approvalPolicy}</span>
              </div>
              {approvalPolicy === "pin" && pin && (
                <div className="mt-1.5 flex items-center justify-between">
                  <span className="text-slate-400">Share this 6-digit PIN:</span>
                  <span className="rounded-md border border-amber-500/40 bg-amber-500/15 px-2.5 py-0.5 font-mono text-sm font-bold tracking-widest text-amber-300">
                    {pin}
                  </span>
                </div>
              )}
              {approvalPolicy === "manual" && (
                <p className="mt-1 text-slate-400">
                  Workers appear in the Host Approval banner; per-worker HMAC secrets are issued automatically upon approval.
                </p>
              )}
              {approvalPolicy === "github-collaborator" && (
                <p className="mt-1 text-slate-400">
                  GitHub collaborators with push access auto-approve; others wait for Host approval.
                </p>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

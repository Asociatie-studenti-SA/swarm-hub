import { Check, Copy } from "lucide-react";
import QRCode from "qrcode";
import { useEffect, useState } from "react";
import type { ApprovalPolicy, ConnectivityMode } from "../lib/types";
import { AppleRow, AppleSection, AppleSheet } from "./apple/Primitives";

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

const POLICY_LABEL: Record<ApprovalPolicy, string> = {
  manual: "Host Approval Required",
  pin: "6-Digit PIN",
  "github-collaborator": "GitHub Collaborators"
};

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
    // Always use dark-on-white quiet zone so cameras scan reliably regardless of OS Light/Dark mode
    void QRCode.toString(inviteCode, {
      type: "svg",
      margin: 2,
      width: 184,
      color: { dark: "#000000", light: "#ffffff" }
    }).then(setQrSvg);
  }, [open, inviteCode]);

  const copy = async (which: "code" | "url", val: string) => {
    await navigator.clipboard.writeText(val);
    setCopied(which);
    setTimeout(() => setCopied(null), 1500);
  };

  return (
    <AppleSheet
      open={open}
      onClose={onClose}
      title="Invite Worker Laptops"
      subtitle={`${sessionName} · ${connectivityMode}`}
      maxWidth="max-w-lg"
    >
      <div className="flex flex-col items-center justify-center rounded-[16px] bg-white p-4" style={{ border: "0.5px solid var(--separator)" }}>
        {qrSvg ? (
          <div className="overflow-hidden rounded-lg" dangerouslySetInnerHTML={{ __html: qrSvg }} />
        ) : (
          <div className="h-44 w-44 rounded-lg bg-black/5" />
        )}
        <span className="mt-2 text-[12px] text-[#3c3c43]">Scan QR or copy the invite code below</span>
      </div>

      <AppleSection title="Connection Details">
        <AppleRow
          label="Invite Code"
          subtitle={<code className="break-all text-[11px] text-[var(--accent-text)]">{inviteCode}</code>}
          trailing={
            <button
              type="button"
              onClick={() => void copy("code", inviteCode)}
              className="apple-btn apple-btn--tinted"
            >
              {copied === "code" ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              <span>{copied === "code" ? "Copied" : "Copy"}</span>
            </button>
          }
        />
        <AppleRow
          label="Hub Address"
          subtitle={<code className="text-[11px]">{reachableUrl}</code>}
          trailing={
            <button
              type="button"
              onClick={() => void copy("url", reachableUrl)}
              className="apple-btn apple-btn--neutral"
            >
              {copied === "url" ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              <span>{copied === "url" ? "Copied" : "Copy"}</span>
            </button>
          }
        />
      </AppleSection>

      <AppleSection
        title="Security"
        footer={
          approvalPolicy === "manual"
            ? "Joining devices appear at the top of Mission Control for approval. Per-worker HMAC secrets are exchanged automatically."
            : approvalPolicy === "github-collaborator"
              ? "GitHub users with push access on this repository approve automatically."
              : undefined
        }
      >
        <AppleRow label="Access Policy" trailing={<span className="text-[13px] text-[var(--label-2)]">{POLICY_LABEL[approvalPolicy]}</span>} />
        {approvalPolicy === "pin" && pin && (
          <AppleRow
            label="Session PIN"
            trailing={
              <span className="font-mono text-[15px] font-semibold tracking-widest text-[var(--label)]">
                {pin}
              </span>
            }
          />
        )}
      </AppleSection>
    </AppleSheet>
  );
}

import { Check, Copy, Terminal } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { RunnerLogEntry } from "../lib/types";

interface TerminalFeedProps {
  logs: RunnerLogEntry[];
  title?: string;
  heightClass?: string;
  emptyText?: string;
}

export function TerminalFeed({
  logs,
  title = "Console Output",
  heightClass = "h-64",
  emptyText = "No output recorded yet."
}: TerminalFeedProps) {
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [logs.length]);

  const handleCopy = async () => {
    const text = logs
      .map((l) => `${new Date(l.created_at).toLocaleTimeString([], { hour12: false })} [${l.job_id}] ${l.line}`)
      .join("\n");
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="apple-console">
      <div className="apple-console-header">
        <div className="flex items-center gap-2 font-medium">
          <Terminal className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{title}</span>
        </div>
        <div className="flex items-center gap-3">
          <span className="font-mono text-[11px] opacity-75">{logs.length} lines</span>
          {logs.length > 0 && (
            <button
              type="button"
              onClick={() => void handleCopy()}
              aria-label="Copy console output"
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] hover:bg-white/10"
            >
              {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
              <span>{copied ? "Copied" : "Copy"}</span>
            </button>
          )}
        </div>
      </div>
      <div className={`${heightClass} overflow-y-auto p-3 font-mono text-[12px] leading-relaxed`}>
        {logs.length === 0 ? (
          <div className="opacity-50">{emptyText}</div>
        ) : (
          logs.map((entry, i) => {
            const color =
              entry.stream === "stderr"
                ? "#ff6961"
                : entry.stream === "system"
                  ? "#64d2ff"
                  : "#f4f4f5";
            return (
              <div key={`${entry.created_at}-${i}`} className="flex gap-2 whitespace-pre-wrap break-all">
                <span className="shrink-0 opacity-45">
                  {new Date(entry.created_at).toLocaleTimeString([], { hour12: false })}
                </span>
                <span className="shrink-0 opacity-65">[{entry.job_id}]</span>
                <span style={{ color }}>{entry.line}</span>
              </div>
            );
          })
        )}
        <div ref={bottomRef} />
      </div>
    </div>
  );
}

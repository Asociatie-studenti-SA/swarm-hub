import { Terminal } from "lucide-react";
import { useEffect, useRef } from "react";
import type { RunnerLogEntry } from "../lib/types";

interface TerminalFeedProps {
  logs: RunnerLogEntry[];
  title?: string;
  heightClass?: string;
  emptyText?: string;
}

export function TerminalFeed({
  logs,
  title = "Live Stream",
  heightClass = "h-64",
  emptyText = "Waiting for output..."
}: TerminalFeedProps) {
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [logs.length]);

  return (
    <div className="flex flex-col overflow-hidden rounded-xl border border-slate-800 bg-[#060911]">
      <div className="flex items-center justify-between border-b border-slate-800/80 bg-[#0b1120] px-3 py-2">
        <div className="flex items-center gap-2 text-xs font-medium text-slate-300">
          <Terminal className="h-3.5 w-3.5 text-cyan-400" />
          <span>{title}</span>
        </div>
        <span className="font-mono text-[10px] text-slate-500">{logs.length} lines</span>
      </div>
      <div className={`${heightClass} overflow-y-auto p-3 font-mono text-xs leading-relaxed`}>
        {logs.length === 0 ? (
          <div className="text-slate-600">{emptyText}</div>
        ) : (
          logs.map((entry, i) => {
            const color =
              entry.stream === "stderr"
                ? "text-rose-400"
                : entry.stream === "system"
                  ? "text-cyan-400"
                  : "text-slate-200";
            return (
              <div key={`${entry.created_at}-${i}`} className="flex gap-2 whitespace-pre-wrap break-all">
                <span className="shrink-0 text-slate-600">
                  {new Date(entry.created_at).toLocaleTimeString([], { hour12: false })}
                </span>
                <span className="shrink-0 text-slate-500">[{entry.job_id}]</span>
                <span className={color}>{entry.line}</span>
              </div>
            );
          })
        )}
        <div ref={bottomRef} />
      </div>
    </div>
  );
}

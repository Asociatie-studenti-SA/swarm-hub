import { Check, ChevronDown, ChevronRight, SlidersHorizontal, Zap } from "lucide-react";
import { useState } from "react";
import type { PipelineConfig, PipelinePreset, PipelineStageId } from "../lib/types";

export function makePipelinePreset(preset: PipelinePreset): PipelineConfig {
  const defaults: Record<PipelineStageId, { label: string; rules: string }> = {
    spec: {
      label: "Spec & Contract",
      rules: "Author docs/SPEC.md defining stack, file ownership table, module APIs, and acceptance criteria before parallel builds."
    },
    plan: {
      label: "Task Breakdown",
      rules: "Split the project into small decoupled subtasks (1-5 files each) with disjoint scope_paths and test commands."
    },
    build: {
      label: "Parallel Build",
      rules: "Dispatch subtasks to online workers with most free slots. Each worker isolates edits in a git worktree."
    },
    review: {
      label: "Multi-Judge Review",
      rules: "Run read-only remote judge panels across workers. Require average score >= threshold; otherwise trigger a redo."
    },
    merge: {
      label: "PR Merge & Sync",
      rules: "Merge passing PRs onto main, update canonical facts/main SHA, and broadcast MAIN_UPDATED."
    }
  };
  const enabled: Record<PipelinePreset, Record<PipelineStageId, boolean>> = {
    "full-swarm": { spec: true, plan: true, build: true, review: true, merge: true },
    "fast-mode": { spec: false, plan: true, build: true, review: false, merge: true },
    "review-only": { spec: false, plan: false, build: false, review: true, merge: false },
    custom: { spec: true, plan: true, build: true, review: true, merge: true }
  };
  const map = enabled[preset];
  return {
    preset,
    stages: (["spec", "plan", "build", "review", "merge"] as const).map((id) => ({
      id,
      label: defaults[id].label,
      enabled: map[id],
      rules: defaults[id].rules
    })),
    judgeCount: preset === "fast-mode" ? 0 : 5,
    scoreThreshold: 8.0,
    maxRetries: 3,
    autoMerge: preset !== "review-only",
    testCommand: "npm test",
    reserveRamMb: 1536,
    slotRamMb: 600
  };
}

interface PipelineEditorProps {
  value: PipelineConfig;
  onChange: (next: PipelineConfig) => void;
}

const PRESET_CARDS: Array<{ id: PipelinePreset; name: string; desc: string }> = [
  { id: "full-swarm", name: "Full Swarm", desc: "Spec → Plan → Build → 5-Judge Review → Merge" },
  { id: "fast-mode", name: "Fast Mode", desc: "Plan → Build → Merge (skips multi-judge panel)" },
  { id: "review-only", name: "Review-Only", desc: "Audit open PRs across worker judges" },
  { id: "custom", name: "Custom", desc: "Toggle any stages & customize rules" }
];

export function PipelineEditor({ value, onChange }: PipelineEditorProps) {
  const [expandedStage, setExpandedStage] = useState<PipelineStageId | null>(null);

  const selectPreset = (preset: PipelinePreset) => {
    if (preset === "custom") {
      onChange({ ...value, preset: "custom" });
    } else {
      onChange(makePipelinePreset(preset));
    }
  };

  const toggleStage = (id: PipelineStageId) => {
    onChange({
      ...value,
      preset: "custom",
      stages: value.stages.map((s) => (s.id === id ? { ...s, enabled: !s.enabled } : s))
    });
  };

  const updateStageRules = (id: PipelineStageId, rules: string) => {
    onChange({
      ...value,
      preset: "custom",
      stages: value.stages.map((s) => (s.id === id ? { ...s, rules } : s))
    });
  };

  return (
    <div className="space-y-4">
      <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
        {PRESET_CARDS.map((p) => {
          const active = value.preset === p.id;
          return (
            <button
              key={p.id}
              type="button"
              onClick={() => selectPreset(p.id)}
              className={`rounded-xl border p-3 text-left transition ${
                active
                  ? "border-cyan-400 bg-cyan-500/10 shadow-[0_0_0_1px_rgba(34,211,238,0.3)]"
                  : "border-slate-800 bg-[#0b1120] hover:border-slate-700"
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="text-sm font-semibold text-white">{p.name}</span>
                {active && <Zap className="h-3.5 w-3.5 text-cyan-400" />}
              </div>
              <p className="mt-1 text-[11px] leading-snug text-slate-400">{p.desc}</p>
            </button>
          );
        })}
      </div>

      {/* Stage Strip */}
      <div className="space-y-2 rounded-xl border border-slate-800 bg-[#0b1120] p-3.5">
        <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
          <SlidersHorizontal className="h-3.5 w-3.5 text-cyan-400" />
          <span>Pipeline Stages (Click pill to toggle, arrow to edit rules)</span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {value.stages.map((stage, idx) => (
            <div key={stage.id} className="flex items-center gap-1">
              <div
                className={`inline-flex items-center rounded-lg border text-xs font-medium transition ${
                  stage.enabled
                    ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-200"
                    : "border-slate-800 bg-slate-900/60 text-slate-500"
                }`}
              >
                <button
                  type="button"
                  onClick={() => toggleStage(stage.id)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5"
                >
                  <span
                    className={`flex h-3.5 w-3.5 items-center justify-center rounded border ${
                      stage.enabled ? "border-emerald-400 bg-emerald-400 text-slate-950" : "border-slate-600"
                    }`}
                  >
                    {stage.enabled && <Check className="h-2.5 w-2.5" />}
                  </span>
                  <span>{stage.label}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setExpandedStage(expandedStage === stage.id ? null : stage.id)}
                  className="border-l border-slate-700/60 px-1.5 py-1.5 hover:text-white"
                  title="Edit stage rules"
                >
                  {expandedStage === stage.id ? (
                    <ChevronDown className="h-3.5 w-3.5" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5" />
                  )}
                </button>
              </div>
              {idx < value.stages.length - 1 && <span className="text-slate-600">→</span>}
            </div>
          ))}
        </div>

        {expandedStage && (
          <div className="mt-2 rounded-lg border border-slate-800 bg-[#090d16] p-3">
            <label className="text-xs font-medium text-cyan-300">
              Rules for {value.stages.find((s) => s.id === expandedStage)?.label}
            </label>
            <textarea
              rows={2}
              value={value.stages.find((s) => s.id === expandedStage)?.rules || ""}
              onChange={(e) => updateStageRules(expandedStage, e.target.value)}
              className="mt-1.5 w-full rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-2 text-xs text-slate-200 focus:border-cyan-500 focus:outline-none"
            />
          </div>
        )}
      </div>

      {/* Numeric & Gate Controls */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <label className="rounded-xl border border-slate-800 bg-[#0b1120] p-3 text-xs">
          <span className="text-slate-400">Judges per PR</span>
          <input
            type="number"
            min={0}
            max={10}
            value={value.judgeCount}
            onChange={(e) => onChange({ ...value, judgeCount: Number(e.target.value) })}
            className="mt-1 w-full rounded-lg border border-slate-800 bg-[#090d16] px-2.5 py-1.5 font-mono text-sm text-white focus:border-cyan-500 focus:outline-none"
          />
        </label>
        <label className="rounded-xl border border-slate-800 bg-[#0b1120] p-3 text-xs">
          <span className="text-slate-400">Pass Score Threshold (/10)</span>
          <input
            type="number"
            min={1}
            max={10}
            step={0.5}
            value={value.scoreThreshold}
            onChange={(e) => onChange({ ...value, scoreThreshold: Number(e.target.value) })}
            className="mt-1 w-full rounded-lg border border-slate-800 bg-[#090d16] px-2.5 py-1.5 font-mono text-sm text-white focus:border-cyan-500 focus:outline-none"
          />
        </label>
        <label className="rounded-xl border border-slate-800 bg-[#0b1120] p-3 text-xs">
          <span className="text-slate-400">Max Redo Retries</span>
          <input
            type="number"
            min={0}
            max={10}
            value={value.maxRetries}
            onChange={(e) => onChange({ ...value, maxRetries: Number(e.target.value) })}
            className="mt-1 w-full rounded-lg border border-slate-800 bg-[#090d16] px-2.5 py-1.5 font-mono text-sm text-white focus:border-cyan-500 focus:outline-none"
          />
        </label>
        <label className="rounded-xl border border-slate-800 bg-[#0b1120] p-3 text-xs">
          <span className="text-slate-400">Test Command</span>
          <input
            type="text"
            value={value.testCommand}
            onChange={(e) => onChange({ ...value, testCommand: e.target.value })}
            className="mt-1 w-full rounded-lg border border-slate-800 bg-[#090d16] px-2.5 py-1.5 font-mono text-xs text-white focus:border-cyan-500 focus:outline-none"
          />
        </label>
      </div>

      <label className="flex cursor-pointer items-center justify-between rounded-xl border border-slate-800 bg-[#0b1120] px-4 py-3 text-xs">
        <div>
          <span className="font-semibold text-slate-200">Auto-Merge Passing PRs</span>
          <p className="text-slate-400">When off, passing PRs wait for manual Merge confirmation in Host Mission Control.</p>
        </div>
        <input
          type="checkbox"
          checked={value.autoMerge}
          onChange={(e) => onChange({ ...value, autoMerge: e.target.checked })}
          className="h-4 w-4 accent-cyan-400"
        />
      </label>
    </div>
  );
}

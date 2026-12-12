import { ChevronDown, ChevronRight } from "lucide-react";
import { useState } from "react";
import type { PipelineConfig, PipelinePreset, PipelineStageId } from "../lib/types";
import { AppleRow, AppleSection, AppleSegmentedControl, AppleSwitch } from "./apple/Primitives";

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
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[13px] font-medium text-[var(--label)]">Workflow Preset</span>
        <AppleSegmentedControl<PipelinePreset>
          ariaLabel="Workflow Preset"
          value={value.preset}
          onChange={selectPreset}
          options={[
            { value: "full-swarm", label: "Full Swarm" },
            { value: "fast-mode", label: "Fast Mode" },
            { value: "review-only", label: "Review-Only" },
            { value: "custom", label: "Custom" }
          ]}
        />
      </div>

      <AppleSection title="Pipeline Stages" footer="Toggle stages on or expand a row to customize its orchestrator instructions.">
        {value.stages.map((stage) => {
          const isOpen = expandedStage === stage.id;
          return (
            <div key={stage.id} className="apple-list-row apple-list-row--block">
              <div className="flex w-full items-center justify-between gap-3 px-4 py-2.5">
                <button
                  type="button"
                  onClick={() => setExpandedStage(isOpen ? null : stage.id)}
                  className="flex min-w-0 flex-1 items-center gap-2 text-left"
                >
                  {isOpen ? (
                    <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--label-2)]" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--label-2)]" />
                  )}
                  <span className={`text-[14px] font-medium ${stage.enabled ? "text-[var(--label)]" : "text-[var(--label-2)]"}`}>
                    {stage.label}
                  </span>
                </button>
                <AppleSwitch
                  checked={stage.enabled}
                  onChange={() => toggleStage(stage.id)}
                  ariaLabel={`Toggle ${stage.label}`}
                />
              </div>
              {isOpen && (
                <div className="px-4 pb-3 pl-9">
                  <textarea
                    rows={2}
                    value={stage.rules}
                    onChange={(e) => updateStageRules(stage.id, e.target.value)}
                    className="apple-textarea text-[12px]"
                  />
                </div>
              )}
            </div>
          );
        })}
      </AppleSection>

      <AppleSection title="Quality Gate & Verification">
        <AppleRow
          label="Judges per Pull Request"
          trailing={
            <input
              type="number"
              min={0}
              max={10}
              value={value.judgeCount}
              onChange={(e) => onChange({ ...value, judgeCount: Number(e.target.value) })}
              className="apple-field w-20 text-right font-mono"
            />
          }
        />
        <AppleRow
          label="Pass Score Threshold (/10)"
          trailing={
            <input
              type="number"
              min={1}
              max={10}
              step={0.5}
              value={value.scoreThreshold}
              onChange={(e) => onChange({ ...value, scoreThreshold: Number(e.target.value) })}
              className="apple-field w-20 text-right font-mono"
            />
          }
        />
        <AppleRow
          label="Max Redo Retries"
          trailing={
            <input
              type="number"
              min={0}
              max={10}
              value={value.maxRetries}
              onChange={(e) => onChange({ ...value, maxRetries: Number(e.target.value) })}
              className="apple-field w-20 text-right font-mono"
            />
          }
        />
        <AppleRow
          label="Test Command"
          trailing={
            <input
              type="text"
              value={value.testCommand}
              onChange={(e) => onChange({ ...value, testCommand: e.target.value })}
              className="apple-field w-44 font-mono text-[12px]"
            />
          }
        />
        <AppleRow
          label="Auto-Merge Passing PRs"
          subtitle="When off, passing PRs await manual approval in Pull Requests"
          trailing={
            <AppleSwitch
              checked={value.autoMerge}
              onChange={(next) => onChange({ ...value, autoMerge: next })}
              ariaLabel="Auto-Merge Passing PRs"
            />
          }
        />
      </AppleSection>
    </div>
  );
}

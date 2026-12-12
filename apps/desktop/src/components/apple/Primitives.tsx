import { ChevronRight, X } from "lucide-react";
import { useEffect, type ReactNode } from "react";

export function AppleSegmentedControl<T extends string>({
  options,
  value,
  onChange,
  ariaLabel
}: {
  options: Array<{ value: T; label: string }>;
  value: T;
  onChange: (val: T) => void;
  ariaLabel?: string;
}) {
  return (
    <div className="apple-segmented" role="group" aria-label={ariaLabel}>
      {options.map((opt) => (
        <button
          key={opt.value}
          type="button"
          aria-pressed={value === opt.value}
          onClick={() => onChange(opt.value)}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}

export function AppleSwitch({
  checked,
  onChange,
  ariaLabel
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  ariaLabel: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      className="apple-switch"
      onClick={() => onChange(!checked)}
    />
  );
}

export function AppleSection({
  title,
  action,
  footer,
  children
}: {
  title?: string;
  action?: ReactNode;
  footer?: string;
  children: ReactNode;
}) {
  return (
    <section>
      {(title || action) && (
        <div className="apple-list-header">
          <span>{title}</span>
          {action}
        </div>
      )}
      <div className="apple-list">{children}</div>
      {footer && <div className="apple-list-footer">{footer}</div>}
    </section>
  );
}

export function AppleRow({
  label,
  subtitle,
  leading,
  trailing,
  chevron,
  onClick,
  testId
}: {
  label: ReactNode;
  subtitle?: ReactNode;
  leading?: ReactNode;
  trailing?: ReactNode;
  chevron?: boolean;
  onClick?: () => void;
  testId?: string;
}) {
  const inner = (
    <>
      <div className="flex min-w-0 flex-1 items-center gap-3">
        {leading && <div className="shrink-0">{leading}</div>}
        <div className="min-w-0 flex-1">
          <div className="text-[14px] font-medium text-[var(--label)]">{label}</div>
          {subtitle && (
            <div className="mt-0.5 break-words text-[12px] text-[var(--label-2)]">{subtitle}</div>
          )}
        </div>
      </div>
      {(trailing || chevron) && (
        <div className="flex shrink-0 items-center gap-2">
          {trailing}
          {chevron && <ChevronRight className="h-4 w-4 text-[var(--label-3)]" aria-hidden="true" />}
        </div>
      )}
    </>
  );

  if (onClick) {
    return (
      <button type="button" onClick={onClick} data-testid={testId} className="apple-list-row">
        {inner}
      </button>
    );
  }

  return (
    <div data-testid={testId} className="apple-list-row">
      {inner}
    </div>
  );
}

export function AppleSheet({
  open,
  title,
  subtitle,
  onClose,
  maxWidth = "max-w-xl",
  headerAction,
  children
}: {
  open: boolean;
  title: string;
  subtitle?: string;
  onClose: () => void;
  maxWidth?: string;
  headerAction?: ReactNode;
  children: ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="apple-sheet-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className={`apple-sheet ${maxWidth}`}>
        <div
          className="flex items-center justify-between gap-3 px-5 py-3.5"
          style={{
            background: "var(--bg-cell)",
            borderBottom: "0.5px solid var(--separator)"
          }}
        >
          <div className="min-w-0">
            <h2 className="truncate text-[16px] font-semibold text-[var(--label)]">{title}</h2>
            {subtitle && (
              <p className="mt-0.5 truncate text-[12px] text-[var(--label-2)]">{subtitle}</p>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {headerAction}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="apple-btn apple-btn--neutral"
              style={{ padding: "0 10px" }}
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
        <div className="flex-1 overflow-y-auto p-5 space-y-5">{children}</div>
      </div>
    </div>
  );
}

export function StatusDot({
  tone,
  label
}: {
  tone: "ok" | "busy" | "warn" | "error" | "idle";
  label: string;
}) {
  const colorMap: Record<typeof tone, { dot: string; text: string }> = {
    ok: { dot: "var(--green)", text: "var(--green-text)" },
    busy: { dot: "var(--accent)", text: "var(--accent-text)" },
    warn: { dot: "var(--orange)", text: "var(--orange-text)" },
    error: { dot: "var(--red)", text: "var(--red-text)" },
    idle: { dot: "var(--gray)", text: "var(--label-2)" }
  };
  const c = colorMap[tone];

  return (
    <span className="inline-flex items-center gap-1.5 text-[12px] font-medium" style={{ color: c.text }}>
      <span
        aria-hidden="true"
        className="inline-block h-2 w-2 rounded-full"
        style={{ backgroundColor: c.dot }}
      />
      <span>{label}</span>
    </span>
  );
}

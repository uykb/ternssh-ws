import { ClipboardPaste, Sparkles } from "lucide-react";
import { useT } from "@/i18n";
import { cn } from "@/lib/utils";

export interface MobileTerminalKeybarProps {
  disabled?: boolean;
  ctrlActive: boolean;
  altActive: boolean;
  onToggleCtrl: () => void;
  onToggleAlt: () => void;
  onSendInput: (data: string) => void;
  onPaste: () => void;
  onOpenAi: () => void;
  className?: string;
}

const CTRL_QUICK_KEYS: ReadonlyArray<{ label: string; sequence: string }> = [
  { label: "C", sequence: "\x03" },
  { label: "D", sequence: "\x04" },
  { label: "Z", sequence: "\x1a" },
  { label: "R", sequence: "\x12" },
  { label: "L", sequence: "\x0c" },
];

const NAV_KEYS: ReadonlyArray<{ label: string; sequence: string; aria: string }> = [
  { label: "↑", sequence: "\x1b[A", aria: "Arrow Up" },
  { label: "↓", sequence: "\x1b[B", aria: "Arrow Down" },
  { label: "←", sequence: "\x1b[D", aria: "Arrow Left" },
  { label: "→", sequence: "\x1b[C", aria: "Arrow Right" },
];

const SYMBOL_KEYS: ReadonlyArray<string> = ["|", "/", "~", "-"];

export function MobileTerminalKeybar({
  disabled = false,
  ctrlActive,
  altActive,
  onToggleCtrl,
  onToggleAlt,
  onSendInput,
  onPaste,
  onOpenAi,
  className,
}: MobileTerminalKeybarProps) {
  const t = useT();

  const preventFocusLoss = (event: React.MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
  };

  const handleSendKey = (sequence: string) => {
    if (disabled) return;
    if (altActive && sequence.length === 1) {
      onSendInput(`\x1b${sequence}`);
      onToggleAlt();
      return;
    }
    onSendInput(sequence);
  };

  const pillClass =
    "glass-pill inline-flex h-9 min-w-[36px] shrink-0 cursor-pointer items-center justify-center rounded-full px-2.5 text-xs font-medium text-[var(--color-foreground)] select-none touch-manipulation transition-all active:scale-95 hover:bg-[var(--glass-pill-hover-bg)] disabled:pointer-events-none disabled:opacity-40";

  const activeModifierClass =
    "border-[var(--color-primary)] bg-[var(--color-primary)] font-semibold text-[var(--color-primary-foreground)] ring-1 ring-[var(--color-primary)]/40 shadow-[inset_0_1px_1px_rgb(255_255_255/0.35),0_2px_10px_color-mix(in_srgb,var(--color-primary)_38%,transparent)] hover:bg-[var(--color-primary)] hover:brightness-105";

  return (
    <div
      className={cn(
        "widget-no-drag glass-popover mt-1.5 flex items-center gap-1 overflow-x-auto overscroll-x-contain rounded-[18px] px-1.5 py-1",
        "[-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
        className,
      )}
      role="toolbar"
      aria-label={t("terminal.mobileKeybarLabel")}
    >
      <button
        type="button"
        disabled={disabled}
        className={pillClass}
        onMouseDown={preventFocusLoss}
        onClick={() => handleSendKey("\x1b")}
      >
        Esc
      </button>

      <button
        type="button"
        disabled={disabled}
        className={pillClass}
        onMouseDown={preventFocusLoss}
        onClick={() => handleSendKey("\t")}
      >
        Tab
      </button>

      <button
        type="button"
        disabled={disabled}
        aria-pressed={ctrlActive}
        className={cn(pillClass, ctrlActive && activeModifierClass)}
        onMouseDown={preventFocusLoss}
        onClick={onToggleCtrl}
      >
        Ctrl
      </button>

      {ctrlActive &&
        CTRL_QUICK_KEYS.map((item) => (
          <button
            key={item.label}
            type="button"
            disabled={disabled}
            className={cn(
              pillClass,
              "min-w-[34px] border-[var(--color-primary)]/45 bg-[var(--color-primary)]/16 px-2 font-mono font-semibold text-sky-700 dark:text-sky-300",
            )}
            onMouseDown={preventFocusLoss}
            onClick={() => {
              onSendInput(item.sequence);
              onToggleCtrl();
            }}
            aria-label={`Ctrl+${item.label}`}
          >
            ^{item.label}
          </button>
        ))}

      <button
        type="button"
        disabled={disabled}
        aria-pressed={altActive}
        className={cn(pillClass, altActive && activeModifierClass)}
        onMouseDown={preventFocusLoss}
        onClick={onToggleAlt}
      >
        Alt
      </button>

      <span
        aria-hidden
        className="mx-0.5 h-5 w-px shrink-0 bg-[var(--glass-border)]"
      />

      {NAV_KEYS.map((key) => (
        <button
          key={key.label}
          type="button"
          disabled={disabled}
          aria-label={key.aria}
          className={cn(pillClass, "min-w-[34px] px-1.5 text-sm")}
          onMouseDown={preventFocusLoss}
          onClick={() => handleSendKey(key.sequence)}
        >
          {key.label}
        </button>
      ))}

      <span
        aria-hidden
        className="mx-0.5 h-5 w-px shrink-0 bg-[var(--glass-border)]"
      />

      {SYMBOL_KEYS.map((symbol) => (
        <button
          key={symbol}
          type="button"
          disabled={disabled}
          className={cn(pillClass, "min-w-[34px] px-1.5 font-mono text-sm")}
          onMouseDown={preventFocusLoss}
          onClick={() => handleSendKey(symbol)}
        >
          {symbol}
        </button>
      ))}

      <span
        aria-hidden
        className="mx-0.5 h-5 w-px shrink-0 bg-[var(--glass-border)]"
      />

      <button
        type="button"
        disabled={disabled}
        className={cn(pillClass, "gap-1.5 px-2.5")}
        onMouseDown={preventFocusLoss}
        onClick={onPaste}
        aria-label={t("terminal.paste")}
      >
        <ClipboardPaste className="h-3.5 w-3.5" />
        <span>{t("terminal.paste")}</span>
      </button>

      <button
        type="button"
        className={cn(
          pillClass,
          "gap-1.5 border-[var(--color-primary)]/40 bg-[var(--color-primary)]/14 px-2.5 font-semibold text-sky-700 dark:text-sky-300",
        )}
        onMouseDown={preventFocusLoss}
        onClick={onOpenAi}
      >
        <Sparkles className="h-3.5 w-3.5" />
        <span>AI</span>
      </button>
    </div>
  );
}

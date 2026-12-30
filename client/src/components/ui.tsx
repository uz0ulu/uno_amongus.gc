import { type ReactNode, useEffect, useRef } from "react";

export function Logo({ dim = false }: { dim?: boolean }) {
  return (
    <div className={`logo ${dim ? "logo--dim" : ""}`}>
      <span className="logo__bars" aria-hidden="true">
        <i />
        <i />
        <i />
      </span>
      <span className="logo__text">SPITEDECK</span>
    </div>
  );
}

export type HeaderIcon = "help" | "menu" | "close";

const ICONS: Record<HeaderIcon, ReactNode> = {
  help: <span className="icon-text">?</span>,
  menu: (
    <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <path d="M4 6.5H20M4 12H20M4 17.5H20" />
    </svg>
  ),
  close: (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round">
      <path d="M6 6L18 18M18 6L6 18" />
    </svg>
  ),
};

const ICON_LABELS: Record<HeaderIcon, string> = { help: "How to play", menu: "Menu", close: "Close" };

export function Header({
  icon,
  onIcon,
  dim,
  extra,
}: {
  icon?: HeaderIcon;
  onIcon?: () => void;
  dim?: boolean;
  /** More header buttons, shown before the main icon (e.g. card instructions during play). */
  extra?: ReactNode;
}) {
  return (
    <header className="header">
      <Logo dim={dim} />
      <div className="header__actions">
        {extra}
        {icon && (
          <button type="button" className="icon-button" onClick={onIcon} aria-label={ICON_LABELS[icon]}>
            {ICONS[icon]}
          </button>
        )}
      </div>
    </header>
  );
}

export function CloseButton({ onClick, dark }: { onClick: () => void; dark?: boolean }) {
  return (
    <button type="button" className={`icon-button ${dark ? "icon-button--dark" : ""}`} onClick={onClick} aria-label="Close">
      {ICONS.close}
    </button>
  );
}

/** Bottom sheet over a dimmed screen (chat, menus, pickers). */
export function Sheet({
  title,
  subtitle,
  onClose,
  children,
  footer,
  className = "",
  onBackdrop,
}: {
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  className?: string;
  /** What a tap on the dimmed screen does; closes the sheet by default. */
  onBackdrop?: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    ref.current?.focus();
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="sheet-backdrop" onClick={onBackdrop ?? onClose}>
      <div
        ref={ref}
        className={`sheet ${className}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sheet__grip" aria-hidden="true" />
        <div className="sheet__head">
          <div>
            <h2 className="sheet__title">{title}</h2>
            {subtitle && <p className="sheet__subtitle">{subtitle}</p>}
          </div>
          <CloseButton onClick={onClose} dark />
        </div>
        <div className="sheet__body">{children}</div>
        {footer && <div className="sheet__footer">{footer}</div>}
      </div>
    </div>
  );
}

export function Segmented<T extends string | number>({
  options,
  value,
  onChange,
  disabled,
  label,
}: {
  options: { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  disabled?: boolean;
  label: string;
}) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label} style={{ gridTemplateColumns: `repeat(${options.length}, 1fr)` }}>
      {options.map((o) => (
        <button
          key={String(o.value)}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          className={`chip ${o.value === value ? "chip--on" : ""}`}
          disabled={disabled}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function ChatIcon() {
  return (
    <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round">
      <path d="M4 5.5C4 4.7 4.7 4 5.5 4H18.5C19.3 4 20 4.7 20 5.5V15C20 15.8 19.3 16.5 18.5 16.5H10L6 20V16.5H5.5C4.7 16.5 4 15.8 4 15Z" />
      <circle cx="8.5" cy="10.3" r="0.9" fill="currentColor" />
      <circle cx="12" cy="10.3" r="0.9" fill="currentColor" />
      <circle cx="15.5" cy="10.3" r="0.9" fill="currentColor" />
    </svg>
  );
}

export function SendIcon() {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor">
      <path d="M3.5 20.5L21 12 3.5 3.5 6.5 12ZM6.5 12H13" />
    </svg>
  );
}

export function TrophyIcon({ size = 14 }: { size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="currentColor" aria-hidden="true">
      <path d="M7 3H17V9C17 11.8 14.8 14 12 14S7 11.8 7 9Z" />
      <path d="M7 5H4.5C4.5 8 5.6 9.6 7.4 10M17 5H19.5C19.5 8 18.4 9.6 16.6 10" fill="none" stroke="currentColor" strokeWidth="2" />
      <path d="M11 14H13V18H11ZM8 18.5H16V21H8Z" />
    </svg>
  );
}

export function CardsIcon() {
  return (
    <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <rect x="8" y="3" width="11" height="15" rx="2" />
      <path d="M5 7V19C5 20.1 5.9 21 7 21H15" />
    </svg>
  );
}

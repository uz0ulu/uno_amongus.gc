import type { Card as CardData } from "@gc/shared";
import type { CSSProperties, ReactNode } from "react";
import { CARD_COLORS } from "../lib/palette";

const stroke = {
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 2.4,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
};

/** Wordless symbols for action cards. */
export function CardIcon({ kind }: { kind: CardData["kind"] }) {
  switch (kind) {
    case "skip":
      return (
        <svg viewBox="0 0 24 24" {...stroke}>
          <circle cx="12" cy="12" r="8.5" />
          <path d="M6 18L18 6" />
        </svg>
      );
    case "reverse":
    case "recoil4":
      return (
        <svg viewBox="0 0 24 24" {...stroke}>
          <path d="M7 15.5C5.4 11.2 7.6 6.8 12 6.3L16 6" />
          <path d="M13.5 3.5L16.2 6 13.5 8.6" />
          <path d="M17 8.5C18.6 12.8 16.4 17.2 12 17.7L8 18" />
          <path d="M10.5 20.5L7.8 18 10.5 15.4" />
        </svg>
      );
    case "shield":
      return (
        <svg viewBox="0 0 24 24" {...stroke}>
          <path d="M12 3L19 5.8V11C19 15.6 16 19.2 12 21 8 19.2 5 15.6 5 11V5.8Z" />
          <path d="M9 12L11.2 14.2 15.2 10" />
        </svg>
      );
    case "sweep":
      return (
        <svg viewBox="0 0 24 24" {...stroke}>
          <rect x="4" y="3.5" width="6" height="8.5" rx="1.2" transform="rotate(-14 7 8)" />
          <rect x="9" y="3" width="6" height="8.5" rx="1.2" />
          <rect x="14" y="3.5" width="6" height="8.5" rx="1.2" transform="rotate(14 17 8)" />
          <path d="M12 13.5V18M9.8 16L12 18.2 14.2 16" />
          <path d="M5 20.5H19" />
        </svg>
      );
    case "relay":
      return (
        <svg viewBox="0 0 24 24" {...stroke}>
          <path d="M4 8.5H18M15 5.5L18 8.5 15 11.5" />
          <path d="M20 15.5H6M9 12.5L6 15.5 9 18.5" />
        </svg>
      );
    case "wild":
      return (
        <svg viewBox="0 0 24 24">
          <path d="M12 12V3A9 9 0 0 1 21 12Z" fill={CARD_COLORS.yellow} />
          <path d="M12 12H21A9 9 0 0 1 12 21Z" fill={CARD_COLORS.green} />
          <path d="M12 12V21A9 9 0 0 1 3 12Z" fill={CARD_COLORS.blue} />
          <path d="M12 12H3A9 9 0 0 1 12 3Z" fill={CARD_COLORS.red} />
          {/* The card's ink: white, or dark ink on a yellow-chosen played wild. */}
          <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeWidth="1.6" />
        </svg>
      );
    default:
      return null;
  }
}

const DRAW_LABEL: Partial<Record<CardData["kind"], string>> = {
  draw2: "+2",
  draw4: "+4",
  recoil4: "+4",
  surge6: "+6",
  avalanche10: "+10",
};

/** Accessible name: the face is wordless, screen readers still get a description. */
export function describeCard(card: CardData): string {
  const color = card.color ? `${card.color} ` : "";
  const names: Record<CardData["kind"], string> = {
    number: String(card.number),
    skip: "skip",
    reverse: "reverse",
    draw2: "draw 2",
    draw4: "draw 4",
    shield: "shield",
    sweep: "sweep",
    wild: "wild",
    recoil4: "wild reverse plus 4",
    surge6: "wild plus 6",
    avalanche10: "wild plus 10",
    relay: "wild relay",
  };
  return `${color}${names[card.kind]}`;
}

interface CardProps {
  card: CardData;
  width?: number;
  className?: string;
  style?: CSSProperties;
  onClick?: () => void;
  disabled?: boolean;
}

export function Card({ card, width = 72, className = "", style, onClick, disabled }: CardProps) {
  const wild = card.color === null;
  const label = DRAW_LABEL[card.kind];
  let corner: ReactNode;
  let center: ReactNode;

  if (card.kind === "number") {
    corner = card.number;
    center = <span className="card__value card__value--ruled">{card.number}</span>;
  } else if (card.kind === "recoil4") {
    corner = label;
    center = (
      <span className="card__stack">
        <span className="card__value card__value--small">{label}</span>
        <span className="card__icon card__icon--small">
          <CardIcon kind="recoil4" />
        </span>
      </span>
    );
  } else if (label) {
    corner = label;
    center = <span className={`card__value card__value--ruled ${label.length > 2 ? "card__value--wide" : ""}`}>{label}</span>;
  } else {
    corner = (
      <span className="card__corner-icon">
        <CardIcon kind={card.kind} />
      </span>
    );
    center = (
      <span className="card__icon">
        <CardIcon kind={card.kind} />
      </span>
    );
  }

  const classes = [
    "card",
    wild ? "card--wild" : "",
    card.color === "yellow" ? "card--dark-ink" : "",
    onClick ? "card--button" : "",
    className,
  ].join(" ");
  const vars = {
    "--w": `${width}px`,
    "--face": card.color ? CARD_COLORS[card.color] : "#16191f",
    ...style,
  } as CSSProperties;

  const face = (
    <>
      <span className="card__corner card__corner--tl">{corner}</span>
      <span className="card__center">{center}</span>
      <span className="card__corner card__corner--br">{corner}</span>
    </>
  );

  if (onClick) {
    return (
      <button type="button" className={classes} style={vars} onClick={onClick} aria-label={describeCard(card)} aria-disabled={disabled}>
        <span className="card__face">{face}</span>
      </button>
    );
  }
  return (
    <div className={classes} style={vars} role="img" aria-label={describeCard(card)}>
      <span className="card__face">{face}</span>
    </div>
  );
}

export function CardBack({ width = 72, label = true, className = "" }: { width?: number; label?: boolean; className?: string }) {
  return (
    <div className={`card card--back ${className}`} style={{ "--w": `${width}px` } as CSSProperties} aria-hidden="true">
      <span className="card__face">{label && <span className="card__back-label">SD</span>}</span>
    </div>
  );
}

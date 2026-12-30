import { AVATAR_OPTIONS, type Avatar as AvatarData } from "@gc/shared";
import { type CSSProperties, type ReactNode, useEffect, useState } from "react";
import { Avatar } from "../components/Avatar";
import { CloseButton, Sheet } from "../components/ui";
import { BACKGROUNDS, HAIR_COLORS, OUTFIT_COLORS, SKIN_TONES, darker, shadedSkin } from "../lib/palette";

type Tab = "background" | "face" | "hair" | "expression" | "outfit" | "extras";
const TABS: { id: Tab; label: string }[] = [
  { id: "background", label: "Background" },
  { id: "face", label: "Face" },
  { id: "hair", label: "Hair" },
  { id: "expression", label: "Expression" },
  { id: "outfit", label: "Outfit" },
  { id: "extras", label: "Extras" },
];

const title = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function OptionTiles<K extends "background" | "faceShape" | "hairStyle" | "expression" | "outfit" | "extra">({
  field,
  options,
  avatar,
  onChange,
  keepExtra,
  columns = 3,
}: {
  field: K;
  options: readonly AvatarData[K][];
  avatar: AvatarData;
  onChange: (next: AvatarData) => void;
  keepExtra?: boolean;
  columns?: number;
}) {
  return (
    <div className={`option-grid option-grid--${columns}`} role="radiogroup">
      {options.map((value) => {
        const preview = { ...avatar, [field]: value, ...(keepExtra ? {} : { extra: "none" }) } as AvatarData;
        const selected = avatar[field] === value;
        return (
          <button
            key={String(value)}
            type="button"
            role="radio"
            aria-checked={selected}
            className={`option-tile ${selected ? "option-tile--on" : ""}`}
            onClick={() => onChange({ ...avatar, [field]: value } as AvatarData)}
          >
            <Avatar avatar={preview} size={columns === 4 ? 56 : 64} />
            <span>{field === "extra" && value === "none" ? "None" : title(String(value))}</span>
          </button>
        );
      })}
    </div>
  );
}

function Swatches<K extends "background" | "skinTone" | "hairColor" | "outfitColor">({
  field,
  options,
  colors,
  avatar,
  onChange,
}: {
  field: K;
  options: readonly AvatarData[K][];
  colors: Record<string, string>;
  avatar: AvatarData;
  onChange: (next: AvatarData) => void;
}) {
  return (
    <div className="swatches" role="radiogroup">
      {options.map((value) => (
        <button
          key={String(value)}
          type="button"
          role="radio"
          aria-checked={avatar[field] === value}
          aria-label={title(String(value))}
          className={`swatch ${avatar[field] === value ? "swatch--on" : ""}`}
          style={{ background: colors[String(value)] }}
          onClick={() => onChange({ ...avatar, [field]: value } as AvatarData)}
        />
      ))}
    </div>
  );
}

/** Preview, tabs and options: the editor itself, shared by the side panel and the sheet. */
export function AvatarEditorBody({
  name,
  avatar,
  onChange,
}: {
  name: string;
  avatar: AvatarData;
  onChange: (next: AvatarData) => void;
}) {
  const setAvatar = onChange;
  const [tab, setTab] = useState<Tab>("face");
  const bg = AVATAR_OPTIONS.background;
  const skin = AVATAR_OPTIONS.skinTone;
  const base = SKIN_TONES[avatar.skinTone];

  return (
    <div className="editor">
      <section className="editor__preview">
        <div className="editor__ring">
          <Avatar avatar={avatar} size={164} />
        </div>
        <span className="editor__name">{name || "You"}</span>
      </section>

      <div className="tab-grid" role="tablist">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            className={`chip ${tab === t.id ? "chip--on" : ""}`}
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div className="editor__panel" role="tabpanel">
        {tab === "background" && (
          <>
            <h2 className="panel-title">Background color</h2>
            <OptionTiles field="background" options={bg.slice(0, 6)} avatar={avatar} onChange={setAvatar} keepExtra />
            <h2 className="panel-title">More colors</h2>
            <Swatches field="background" options={bg.slice(6)} colors={BACKGROUNDS} avatar={avatar} onChange={setAvatar} />
          </>
        )}

        {tab === "face" && (
          <>
            <h2 className="panel-title">Face shape</h2>
            <OptionTiles
              field="faceShape"
              options={AVATAR_OPTIONS.faceShape}
              avatar={avatar}
              onChange={setAvatar}
              columns={4}
            />
            <h2 className="panel-title">Skin tone</h2>
            <Swatches field="skinTone" options={skin.slice(0, 6)} colors={SKIN_TONES} avatar={avatar} onChange={setAvatar} />
            <h2 className="panel-title panel-title--muted">Fantasy tones</h2>
            <Swatches field="skinTone" options={skin.slice(6)} colors={SKIN_TONES} avatar={avatar} onChange={setAvatar} />
            <h2 className="panel-title panel-title--muted">Adjust shade</h2>
            <input
              type="range"
              className="shade-slider"
              min={0}
              max={1}
              step={0.01}
              value={avatar.shade}
              aria-label="Adjust shade"
              style={
                {
                  "--from": shadedSkin({ ...avatar, shade: 0 }),
                  "--mid": base,
                  "--to": darker(base, 0.45),
                  "--thumb": shadedSkin(avatar),
                } as CSSProperties
              }
              onChange={(e) => setAvatar({ ...avatar, shade: Number(e.target.value) })}
            />
            <div className="shade-labels">
              <span>Light</span>
              <span>Deep</span>
            </div>
          </>
        )}

        {tab === "hair" && (
          <>
            <h2 className="panel-title">Hair style</h2>
            <OptionTiles field="hairStyle" options={AVATAR_OPTIONS.hairStyle} avatar={avatar} onChange={setAvatar} />
            <h2 className="panel-title">Hair color</h2>
            <Swatches
              field="hairColor"
              options={AVATAR_OPTIONS.hairColor}
              colors={HAIR_COLORS}
              avatar={avatar}
              onChange={setAvatar}
            />
          </>
        )}

        {tab === "expression" && (
          <>
            <h2 className="panel-title">Choose an expression</h2>
            <OptionTiles field="expression" options={AVATAR_OPTIONS.expression} avatar={avatar} onChange={setAvatar} />
            <p className="muted panel-note">Your eyes and mouth change together.</p>
          </>
        )}

        {tab === "outfit" && (
          <>
            <h2 className="panel-title">Clothing style</h2>
            <OptionTiles field="outfit" options={AVATAR_OPTIONS.outfit} avatar={avatar} onChange={setAvatar} />
            <h2 className="panel-title">Clothing color</h2>
            <Swatches
              field="outfitColor"
              options={AVATAR_OPTIONS.outfitColor}
              colors={OUTFIT_COLORS}
              avatar={avatar}
              onChange={setAvatar}
            />
          </>
        )}

        {tab === "extras" && (
          <>
            <h2 className="panel-title">Glasses and hats</h2>
            <OptionTiles field="extra" options={AVATAR_OPTIONS.extra} avatar={avatar} onChange={setAvatar} keepExtra />
            <p className="muted panel-note">Choose an accessory or leave it off.</p>
          </>
        )}
      </div>

    </div>
  );
}

/**
 * The avatar editor, opened from the player's own avatar on any screen. On laptops it is a
 * compact panel on the left that leaves the table, piles, hand and controls usable; on
 * phones a bottom sheet that scrolls inside itself and respects the safe areas. The draft
 * lives with the caller, so "Back to game" can hide the editor and keep unsaved changes.
 */
export function AvatarPanel({
  name,
  avatar,
  onChange,
  onSave,
  onCancel,
  onMinimize,
  wide,
  saving,
  error,
}: {
  name: string;
  avatar: AvatarData;
  onChange: (next: AvatarData) => void;
  onSave: () => void;
  /** Close button, Cancel and Escape: discard unsaved changes. */
  onCancel: () => void;
  /** Phone backdrop tap: hide the sheet, keeping the draft. */
  onMinimize: () => void;
  wide: boolean;
  saving: boolean;
  error: string | null;
}) {
  // Escape cancels, as in every sheet (the phone sheet handles it itself).
  useEffect(() => {
    if (!wide) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onCancel();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [wide, onCancel]);
  const body = <AvatarEditorBody name={name} avatar={avatar} onChange={onChange} />;
  const footer: ReactNode = (
    <>
      {error && (
        <p className="field-error avatar-panel__error" role="alert">
          {error}
        </p>
      )}
      <div className="avatar-panel__actions">
        <button type="button" className="button button--outline" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="button button--primary" onClick={onSave} disabled={saving}>
          {saving ? "Saving…" : "Save Changes"}
        </button>
      </div>
    </>
  );

  if (!wide) {
    return (
      <Sheet title="Customize avatar" onClose={onCancel} onBackdrop={onMinimize} className="sheet--avatar" footer={footer}>
        {body}
      </Sheet>
    );
  }
  return (
    <aside className="avatar-panel" role="dialog" aria-label="Customize avatar">
      <div className="sheet__head avatar-panel__head">
        <h2 className="sheet__title">Customize avatar</h2>
        <CloseButton onClick={onCancel} dark />
      </div>
      <div className="avatar-panel__body">{body}</div>
      <div className="sheet__footer">{footer}</div>
    </aside>
  );
}

import { MAX_PLAYERS, NAME_MAX_LENGTH, TURN_TIMER_CHOICES, normalizeRoomCode } from "@gc/shared";
import { type FormEvent, useState } from "react";
import { Avatar } from "../components/Avatar";
import { Card } from "../components/Card";
import { Header, Segmented, Sheet } from "../components/ui";
import { errorMessage, getNet } from "../lib/net";
import { type PracticeOptions, type Profile, loadPractice, savePractice } from "../lib/storage";

const HERO_CARDS = [
  { id: "hero-7", kind: "number", color: "blue", number: 7 },
  { id: "hero-9", kind: "number", color: "red", number: 9 },
  { id: "hero-2", kind: "draw2", color: "green", number: null },
] as const;

export function Home({
  profile,
  onProfile,
  inviteCode,
  onHome,
  onHelp,
  onAvatar,
}: {
  profile: Profile;
  onProfile: (profile: Profile) => void;
  /** Set when opened from a friend's invite link: the page focuses on joining that room. */
  inviteCode: string | null;
  /** Leave the invite page for the main home screen. */
  onHome: () => void;
  onHelp: () => void;
  onAvatar: () => void;
}) {
  const [code, setCode] = useState(inviteCode ?? "");
  const [busy, setBusy] = useState<"create" | "join" | "bots" | null>(null);
  const [error, setError] = useState<{ field: "name" | "code" | "bots"; text: string } | null>(null);
  const [botsOpen, setBotsOpen] = useState(false);
  const [practice, setPractice] = useState<PracticeOptions>(loadPractice);
  const name = profile.name;

  const requireName = () => {
    if (name.trim()) return true;
    setError({ field: "name", text: errorMessage("invalid_name") });
    return false;
  };

  const create = async () => {
    if (!requireName()) return;
    setBusy("create");
    const reply = await getNet().create(name.trim(), profile.avatar);
    setBusy(null);
    if (!reply.ok) setError({ field: "name", text: errorMessage(reply.error) });
  };

  const join = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!requireName()) return;
    const normalized = normalizeRoomCode(code);
    if (!normalized) {
      setError({ field: "code", text: "Room codes have 6 letters and numbers." });
      return;
    }
    setBusy("join");
    const reply = await getNet().join(normalized, name.trim(), profile.avatar);
    setBusy(null);
    if (!reply.ok) {
      const closed = reply.error === "room_not_found";
      setError({ field: "code", text: closed ? "That room has closed or doesn’t exist. Check the code, or go home and create a new room." : errorMessage(reply.error) });
    }
  };

  const openBots = () => {
    if (!requireName()) return;
    setError(null);
    setBotsOpen(true);
  };

  const startBots = async () => {
    savePractice(practice);
    setBusy("bots");
    const reply = await getNet().practice(name.trim(), profile.avatar, practice);
    setBusy(null);
    if (!reply.ok) setError({ field: "bots", text: errorMessage(reply.error) });
  };

  const goHome = () => {
    setCode("");
    setError(null);
    onHome();
  };

  return (
    <div className="screen home">
      <Header icon="help" onIcon={onHelp} />

      <section className="hero" aria-hidden="true">
        <div className="hero__rings" />
        <div className="hero__fan">
          {HERO_CARDS.map((card, i) => (
            <Card key={card.id} card={card} width={100} className={`hero__card hero__card--${i}`} />
          ))}
        </div>
        <span className="pill pill--maroon hero__pill">2–10 players • Live play</span>
      </section>

      <h1 className="display">
        {inviteCode ? (
          <>
            You’re invited.
            <br />
            Join SpiteDeck.
          </>
        ) : (
          <>
            Game night.
            <br />
            Anywhere.
          </>
        )}
      </h1>
      <p className="muted lede">{inviteCode ? `SpiteDeck room ${inviteCode}` : "SpiteDeck: play with friends. No app, no account."}</p>

      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          void (inviteCode ? join() : create());
        }}
      >
        <label className="field-label" htmlFor="name">
          Your name
        </label>
        <div className="name-row">
          <button type="button" className="name-row__avatar" onClick={onAvatar} aria-label="Customize your avatar">
            <Avatar avatar={profile.avatar} size={48} />
          </button>
          <input
            id="name"
            className="input"
            value={name}
            maxLength={NAME_MAX_LENGTH}
            autoComplete="nickname"
            placeholder="Your name"
            enterKeyHint="go"
            onChange={(e) => {
              onProfile({ ...profile, name: e.target.value });
              if (error?.field === "name") setError(null);
            }}
          />
        </div>
        {error?.field === "name" && <p className="field-error">{error.text}</p>}
        {!inviteCode && (
          <div className="home-actions">
            <button type="button" className="button button--primary" disabled={busy !== null} onClick={create}>
              {busy === "create" ? "Creating…" : "Create a Room"}
            </button>
            <button type="button" className="button button--secondary" disabled={busy !== null} onClick={openBots}>
              Play with Bots
            </button>
          </div>
        )}
      </form>

      <div className="divider">
        <span>{inviteCode ? "JOIN YOUR FRIENDS" : "OR JOIN A FRIEND"}</span>
      </div>

      <form className="stack" onSubmit={join}>
        <label className="field-label" htmlFor="code">
          Room code
        </label>
        <div className="join-row">
          <input
            id="code"
            className="input input--code"
            value={code}
            placeholder="Enter 6-character code"
            autoCapitalize="characters"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            maxLength={9}
            onChange={(e) => {
              setCode(e.target.value.toUpperCase());
              if (error?.field === "code") setError(null);
            }}
          />
          <button
            type="submit"
            className={`button ${inviteCode ? "button--primary" : "button--secondary"} join-row__button`}
            disabled={busy !== null}
          >
            {busy === "join" ? "Joining…" : "Join Room"}
          </button>
        </div>
        {error?.field === "code" && <p className="field-error">{error.text}</p>}
      </form>

      {inviteCode ? (
        <button type="button" className="button button--outline home__back" onClick={goHome}>
          Back to Home
        </button>
      ) : (
        <p className="footnote">Open a friend’s invite link to join directly.</p>
      )}

      {botsOpen && (
        <Sheet
          title="Play with Bots"
          subtitle="Practice on your own. Same rules, same table."
          onClose={() => setBotsOpen(false)}
          className="sheet--compact"
          footer={
            <>
              {error?.field === "bots" && <p className="field-error">{error.text}</p>}
              <button type="button" className="button button--primary button--tall" disabled={busy !== null} onClick={startBots}>
                {busy === "bots" ? "Starting…" : "Start game"}
              </button>
            </>
          }
        >
          <p className="field-label field-label--plain">Number of bots</p>
          <div className="stepper" role="group" aria-label="Number of bots">
            <button
              type="button"
              className="button button--secondary stepper__button"
              disabled={practice.bots <= 1}
              onClick={() => setPractice({ ...practice, bots: practice.bots - 1 })}
              aria-label="Fewer bots"
            >
              −
            </button>
            <output className="stepper__value" aria-live="polite">
              {practice.bots} {practice.bots === 1 ? "bot" : "bots"}
            </output>
            <button
              type="button"
              className="button button--secondary stepper__button"
              disabled={practice.bots >= MAX_PLAYERS - 1}
              onClick={() => setPractice({ ...practice, bots: practice.bots + 1 })}
              aria-label="More bots"
            >
              +
            </button>
          </div>
          <p className="field-label field-label--plain">Bot difficulty</p>
          <Segmented
            label="Bot difficulty"
            options={[
              { value: "easy", label: "Easy" },
              { value: "hard", label: "Hard" },
            ]}
            value={practice.botDifficulty}
            onChange={(botDifficulty) => setPractice({ ...practice, botDifficulty })}
          />
          <p className="field-label field-label--plain">Turn timer</p>
          <Segmented
            label="Turn timer"
            options={TURN_TIMER_CHOICES.map((t) => ({ value: t, label: t === 0 ? "Off" : `${t}s` }))}
            value={practice.turnTimer}
            onChange={(turnTimer) => setPractice({ ...practice, turnTimer })}
          />
        </Sheet>
      )}
    </div>
  );
}

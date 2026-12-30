import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./tokens.css";
import "./app.css";
import { installKeyboardRestore } from "./lib/keyboard";

// iPhone Safari: put the page back where it was once the keyboard closes (lib/keyboard.ts).
installKeyboardRestore();

// The visible height, which shrinks when the iPhone keyboard opens: the chat panel sizes to it.
const viewport = window.visualViewport;
if (viewport) {
  const sync = () => document.documentElement.style.setProperty("--vvh", `${Math.round(viewport.height)}px`);
  viewport.addEventListener("resize", sync);
  sync();
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./tokens.css";
import "./app.css";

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

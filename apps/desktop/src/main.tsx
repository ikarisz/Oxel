import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "./styles.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app";
import { openDemo } from "./files";
import { startMcp } from "./mcp-host";
import { useStore } from "./store";

startMcp();
// ?demo opens the bundled example (used for screenshots and quick checks).
if (new URLSearchParams(location.search).has("demo")) void openDemo();
void useStore.getState().refreshKeyAndModels();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

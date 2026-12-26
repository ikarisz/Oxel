import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "./styles.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app";
import { openDemo, openPath } from "./files";
import { startMcp } from "./mcp-host";
import { getLaunchFile } from "./native";
import { useStore } from "./store";

startMcp();
void useStore.getState().refreshMcpInfo();
void useStore.getState().refreshKeyAndModels();

// Open CLI launch file if provided, otherwise check ?demo query param.
if (new URLSearchParams(location.search).has("demo")) {
  void openDemo();
} else {
  void getLaunchFile().then((p) => {
    if (p) void openPath(p, { skipConfirm: true }).catch(() => {});
  });
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

import "@mantine/core/styles.css";
import "@mantine/notifications/styles.css";
import "./theme/tokens.css";
import "./index.css";

import { createRoot } from "react-dom/client";

import { startPwa } from "./pwa/pwa";
import { WatchParty } from "./WatchParty";

// Redirect old-style URLs
if (window.location.hash && window.location.pathname === "/") {
  const hashRoomId = window.location.hash.substring(1);
  window.location.href = "/watch/" + hashRoomId;
}

// The service worker (production builds), the install prompt and new-version checks
startPwa();
const container = document.getElementById("root");
const root = createRoot(container!);
root.render(<WatchParty />);

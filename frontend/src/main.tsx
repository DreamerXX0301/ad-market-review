import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./style.css";
import "./workbenchTheme.css";
import "./features/desk/Desk.css";
if (new URLSearchParams(location.search).get("ui") !== "classic") {
  document.documentElement.dataset.layout = "desk";
}
ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);

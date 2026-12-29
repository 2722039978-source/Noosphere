import { restoreLanguage } from './lib/language';
import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "@/stores/experience-store";
// MiSans 在设计体系内按实际字重加载，字体与许可来自本地 RhineLabUI。
import "./index.css";

// The composer handles selected files. Drops elsewhere must not navigate the WebView to a file.
const preventFileNavigation = (event: DragEvent) => {
  if (event.dataTransfer?.types.includes('Files')) event.preventDefault();
};
window.addEventListener('dragover', preventFileNavigation);
window.addEventListener('drop', preventFileNavigation);
if (import.meta.hot) import.meta.hot.dispose(() => {
  window.removeEventListener('dragover', preventFileNavigation);
  window.removeEventListener('drop', preventFileNavigation);
});

function mount() {
  ReactDOM.createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>
  );
}

const loading = restoreLanguage();
if (loading) void loading.then(mount, mount);
else mount();

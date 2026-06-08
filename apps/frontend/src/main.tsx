import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { Toaster } from "sonner";
import App from "./App";
import "./index.css";

const root = document.getElementById("root");
if (!root) throw new Error("Root element not found");

createRoot(root).render(
  <StrictMode>
    <BrowserRouter>
      <App />
      <Toaster
        theme="dark"
        toastOptions={{
          style: {
            background: "#111318",
            border: "1px solid rgba(255,255,255,0.08)",
            color: "#e2e8f0",
          },
        }}
      />
    </BrowserRouter>
  </StrictMode>
);

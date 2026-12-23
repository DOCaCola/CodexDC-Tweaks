"use strict";

// The preload runs in an isolated world. The editor element identifies the
// originating composer even when several chats are open in the same window.
let stop;
module.exports = {
  start(api) {
    if (api.process === "main") {
      const main = require("./index.js");
      stop = main.stop;
      return main.start(api);
    }
    const status = document.createElement("div");
    status.setAttribute("role", "status");
    status.className = "fixed bottom-12 left-1/2 -translate-x-1/2 z-50 rounded-lg bg-token-main-surface-primary p-3 shadow-lg";
    status.textContent = "Predictions are unavailable for this chat.";
    let timeout;
    const registration = api.composer.slashCommands.register({
      name: "predict",
      title: "Predict next message",
      description: "Suggest a follow-up for this chat with codex-lb",
      execute() {
        // The slash-command host focuses and clears the editor synchronously.
        const editor = document.activeElement;
        clearTimeout(timeout);
        status.remove();
        if (editor.dispatchEvent(new Event("codexlb:predict", { bubbles: true, cancelable: true }))) {
          document.body.append(status);
          timeout = setTimeout(() => status.remove(), 3000);
        }
      },
    });
    const settings = api.settings.register({
      id: "predictions",
      title: "codex-lb predictions",
      render(root) {
        const label = document.createElement("label");
        label.textContent = "Prediction mode ";
        const select = document.createElement("select");
        select.className = "rounded-md border border-token-border p-1";
        select.add(new Option("Automatic", "automatic"));
        select.add(new Option("On demand", "manual"));
        label.append(select);
        const description = document.createElement("p");
        description.className = "mt-2 text-sm text-token-text-secondary";
        description.textContent = "Keep Show predictions enabled. Automatic follows the server’s per-model settings. On demand limits eligible models to the Predict button and /predict. Each request can consume quota.";
        const status = document.createElement("span");
        status.setAttribute("role", "status");
        root.append(label, description, status);
        async function sync(...args) {
          select.disabled = true;
          try {
            select.value = await api.ipc.invoke("prediction-mode", ...args);
            select.disabled = false;
            status.textContent = "";
          } catch (error) {
            status.textContent = "Cannot access the prediction mode. Reopen settings to retry.";
            api.log.error("codex-lb: prediction mode unavailable", error);
          }
        }
        select.onchange = () => sync(select.value);
        void sync();
        return () => root.replaceChildren();
      },
    });
    stop = () => {
      clearTimeout(timeout);
      status.remove();
      registration.unregister();
      settings.unregister();
    };
  },
  stop() { return stop(); },
};

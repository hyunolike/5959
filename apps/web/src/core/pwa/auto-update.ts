interface AutoUpdateOptions {
  version: string;
  reload: () => void;
  isBusy: () => boolean;
}

/** A submitted form stays protected until it leaves the document, including a failed submit. */
export function startAutoUpdate({
  version,
  reload,
  isBusy,
}: AutoUpdateOptions): () => void {
  let disposed = false;
  let reloading = false;
  let pending = false;
  let request: AbortController | undefined;
  const submitted = new Set<HTMLFormElement>();
  const available = () =>
    document.visibilityState === "visible" && navigator.onLine;

  const applyUpdate = () => {
    for (const form of submitted) {
      if (!form.isConnected) submitted.delete(form);
    }
    if (
      disposed ||
      reloading ||
      !pending ||
      !available() ||
      isBusy() ||
      submitted.size > 0 ||
      hasEditableContent()
    )
      return;
    reloading = true;
    reload();
  };

  const check = async () => {
    if (disposed || reloading || request || !available()) return;
    const controller = new AbortController();
    request = controller;
    const timeout = window.setTimeout(() => controller.abort(), 10_000);
    try {
      const response = await fetch("/api/app-version", {
        cache: "no-store",
        signal: controller.signal,
      });
      if (!response.ok) return;
      const body: unknown = await response.json();
      if (disposed || controller.signal.aborted || !available()) return;
      if (
        typeof body !== "object" ||
        body === null ||
        !("version" in body) ||
        typeof body.version !== "string" ||
        !body.version.trim()
      )
        return;
      pending = body.version !== version;
      applyUpdate();
    } catch {
      // A deployment or connection can be temporarily unavailable. Retry on the next check.
    } finally {
      window.clearTimeout(timeout);
      if (request === controller) request = undefined;
    }
  };

  const resume = () => {
    if (!available()) {
      request?.abort();
      return;
    }
    void check();
  };
  const submit = (event: Event) => {
    if (event.target instanceof HTMLFormElement) submitted.add(event.target);
  };
  const observer = new MutationObserver(applyUpdate);
  observer.observe(document.body, { childList: true, subtree: true });
  const interval = window.setInterval(() => void check(), 60_000);
  document.addEventListener("visibilitychange", resume);
  document.addEventListener("submit", submit, true);
  document.addEventListener("input", applyUpdate);
  document.addEventListener("change", applyUpdate);
  window.addEventListener("focus", resume);
  window.addEventListener("online", resume);
  window.addEventListener("offline", resume);
  void check();

  return () => {
    disposed = true;
    request?.abort();
    window.clearInterval(interval);
    observer.disconnect();
    document.removeEventListener("visibilitychange", resume);
    document.removeEventListener("submit", submit, true);
    document.removeEventListener("input", applyUpdate);
    document.removeEventListener("change", applyUpdate);
    window.removeEventListener("focus", resume);
    window.removeEventListener("online", resume);
    window.removeEventListener("offline", resume);
  };
}

function hasEditableContent(): boolean {
  return Array.from(
    document.querySelectorAll("input, textarea, [contenteditable]"),
  ).some((element) => {
    if (element instanceof HTMLInputElement) {
      return (
        !element.disabled &&
        !element.readOnly &&
        ![
          "hidden",
          "checkbox",
          "radio",
          "submit",
          "button",
          "reset",
          "image",
          "range",
          "color",
        ].includes(element.type) &&
        element.value.length > 0
      );
    }
    if (element instanceof HTMLTextAreaElement) {
      return !element.disabled && !element.readOnly && element.value.length > 0;
    }
    return (
      element.getAttribute("contenteditable") !== "false" &&
      (element.textContent?.trim().length ?? 0) > 0
    );
  });
}

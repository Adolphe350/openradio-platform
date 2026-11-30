"use client";

import { useEffect, useRef, useState } from "react";
import { Icon } from "@/components/icons";

/** Hidden field with the visitor's own timezone, so nobody has to pick one. */
export function TimezoneField() {
  const [tz, setTz] = useState("UTC");
  useEffect(() => {
    try {
      setTz(Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
    } catch {
      /* keep UTC */
    }
  }, []);
  return <input type="hidden" name="timezone" value={tz} />;
}

/** Big "Listen" button that plays the radio exactly as listeners hear it. */
export function ListenButton({ src }: { src: string }) {
  const audio = useRef<HTMLAudioElement | null>(null);
  const [state, setState] = useState<"idle" | "loading" | "playing" | "error">("idle");

  useEffect(() => () => audio.current?.pause(), []);

  function toggle() {
    if (state === "playing" || state === "loading") {
      audio.current?.pause();
      if (audio.current) audio.current.removeAttribute("src");
      setState("idle");
      return;
    }
    const a = new Audio(`${src}?t=${Date.now()}`);
    audio.current = a;
    setState("loading");
    a.addEventListener("playing", () => setState("playing"));
    a.addEventListener("error", () => setState("error"));
    a.play().catch(() => setState("error"));
  }

  return (
    <button type="button" className="easy-btn easy-btn-primary easy-btn-lg" onClick={toggle} aria-pressed={state === "playing"}>
      <Icon name={state === "playing" ? "pause" : "play"} size={22} />
      {state === "playing" ? "Stop listening" : state === "loading" ? "Connecting…" : state === "error" ? "Try again" : "Listen to my radio"}
    </button>
  );
}

/** Copy a link, with a clear "Copied!" confirmation. */
export function CopyLink({ text, label = "Copy link" }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="easy-btn"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
          setTimeout(() => setCopied(false), 2000);
        } catch {
          window.prompt("Copy this link:", text);
        }
      }}
    >
      <Icon name={copied ? "check" : "link"} size={18} />
      {copied ? "Copied!" : label}
    </button>
  );
}

/** Submit button that shows it is working, so people do not click twice. */
export function SubmitButton({
  children,
  className = "easy-btn easy-btn-primary",
  pendingText = "Please wait…",
}: {
  children: React.ReactNode;
  className?: string;
  pendingText?: string;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="submit"
      className={className}
      aria-disabled={busy}
      onClick={(e) => {
        if (busy) {
          e.preventDefault();
          return;
        }
        const form = e.currentTarget.form;
        if (form && form.checkValidity()) setTimeout(() => setBusy(true), 0);
      }}
    >
      {busy ? pendingText : children}
    </button>
  );
}

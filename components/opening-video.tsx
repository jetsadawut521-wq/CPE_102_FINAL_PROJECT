"use client";

import { useEffect, useRef, useState } from "react";

export default function OpeningVideo({ thai }: { thai: boolean }) {
  const [phase, setPhase] = useState<"off" | "playing" | "revealing">("off");
  const visible = phase !== "off";
  const dialogRef = useRef<HTMLDialogElement>(null);
  const checked = useRef(false);

  useEffect(() => {
    if (checked.current) return;
    checked.current = true;

    const navigation = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
    if (!navigation || navigation.type !== "navigate" || window.history.state?.muverseIntroSeen) return;
    const entry = new URL(navigation.name);
    if (entry.pathname !== "/" || entry.searchParams.has("v")) return;
    if (document.referrer && new URL(document.referrer).origin === entry.origin) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    // The intro and Home share a single entry, so Back returns to the previous website.
    window.history.replaceState({ ...window.history.state, muverseIntroSeen: true }, "");
    setPhase("playing");
  }, []);

  useEffect(() => {
    if (!visible) return;
    const dialog = dialogRef.current;
    const dismiss = () => setPhase("off");
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) dismiss();
    };
    dialog?.showModal();
    const timeout = window.setTimeout(dismiss, 6500);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      window.clearTimeout(timeout);
      window.removeEventListener("pageshow", onPageShow);
      dialog?.close();
    };
  }, [visible]);

  useEffect(() => {
    if (phase !== "revealing") return;
    // The fallback also releases the modal if an animation is interrupted.
    const timeout = window.setTimeout(() => setPhase("off"), 700);
    return () => window.clearTimeout(timeout);
  }, [phase]);

  if (!visible) return null;

  const revealHome = () => setPhase("revealing");

  return (
    <dialog className="muverse-opening" ref={dialogRef} data-phase={phase}
      aria-label={thai ? "วิดีโอเปิดตัว Muverse" : "Muverse intro"}
      onCancel={(event) => { event.preventDefault(); revealHome(); }}
      onAnimationEnd={(event) => {
        if (event.target === event.currentTarget && event.animationName === "muverse-opening-reveal") setPhase("off");
      }}>
      <video src="/muverse-intro.mp4" autoPlay muted playsInline aria-hidden="true"
        onEnded={revealHome} onError={() => setPhase("off")} />
    </dialog>
  );
}

"use client";

import { useEffect, useState } from "react";
import "./home-feature-carousel.css";

const FEATURES = [
  {
    id: "formation", title: ["FORMATION", "STUDIO."], thaiTitle: ["จัดฟอร์เมชัน", "ในแบบคุณ"],
    description: "See where everyone stands. Then make the formation your own.",
    thaiDescription: "ดูตำแหน่งนักเต้นแต่ละคน แล้วจัดฟอร์เมชันในแบบของคุณ",
    action: "Create Formation Project", thaiAction: "สร้างโปรเจกต์ฟอร์เมชัน",
  },
  {
    id: "highlights", title: ["AUTO", "HIGHLIGHTS."], thaiTitle: ["ไฮไลต์", "อัตโนมัติ"],
    description: "Find the standout parts of a dance and loop them until they feel natural.",
    thaiDescription: "เจอท่อนเด่นของเพลง แล้วฝึกวนซ้ำจนเต้นได้คล่อง",
    action: "Learn the chorus", thaiAction: "ฝึกท่อนฮุก",
  },
  {
    id: "practice", title: ["PRACTICE", "TOOLS."], thaiTitle: ["เครื่องมือ", "ฝึกเต้น"],
    description: "Mirror the clip, change the speed, and stay on beat with the metronome.",
    thaiDescription: "กลับด้านคลิป ปรับความเร็ว และจับจังหวะด้วยเมโทรนอม",
    action: "Dance Practice", thaiAction: "ฝึกเต้น",
  },
  {
    id: "random", title: ["RANDOM", "DANCE."], thaiTitle: ["สุ่มเพลง", "มาเต้น"],
    description: "Take on a shuffled mix of dance clips and see which moves you remember.",
    thaiDescription: "ลองเต้นตามคลิปที่สุ่มมา แล้วดูว่าจำท่าไหนได้บ้าง",
    action: "Random Dance", thaiAction: "เริ่มสุ่มเต้น",
  },
] as const;

export type HomeFeature = (typeof FEATURES)[number]["id"];
const SLIDE_INTERVAL = 6000;

export default function HomeFeatureCarousel({ thai, onOpen }: { thai: boolean; onOpen: (feature: HomeFeature) => void }) {
  const [position, setPosition] = useState<{ current: number; previous: number | null; direction: number }>({
    current: 0, previous: null, direction: 1,
  });
  const [slideFocused, setSlideFocused] = useState(false);
  const [motionAllowed, setMotionAllowed] = useState(false);

  useEffect(() => {
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setMotionAllowed(!reducedMotion.matches && !document.hidden);
    update();
    reducedMotion.addEventListener("change", update);
    document.addEventListener("visibilitychange", update);
    return () => {
      reducedMotion.removeEventListener("change", update);
      document.removeEventListener("visibilitychange", update);
    };
  }, []);

  const rotating = motionAllowed && !slideFocused;
  useEffect(() => {
    if (!rotating) return;
    const timer = window.setTimeout(() => {
      setPosition(({ current }) => ({ current: (current + 1) % FEATURES.length, previous: current, direction: 1 }));
    }, SLIDE_INTERVAL);
    return () => window.clearTimeout(timer);
  }, [rotating, position.current]);

  const activeFeature = FEATURES[position.current];
  return <section className="home-features" aria-label={thai ? "แนะนำฟีเจอร์ Muverse" : "Explore Muverse"}>
    <div className="home-features__slides" aria-live={rotating ? "off" : "polite"}
      onFocusCapture={() => setSlideFocused(true)} onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setSlideFocused(false);
      }}>
      {FEATURES.map((feature, index) => {
        const active = index === position.current;
        const leaving = index === position.previous;
        return <div key={feature.id} className="home-features__slide" hidden={!active && !leaving}
          aria-hidden={!active} inert={!active} data-phase={leaving ? "leaving" : active && position.previous !== null ? "entering" : undefined}
          data-direction={position.direction} onAnimationEnd={active ? () => setPosition((value) => ({ ...value, previous: null })) : undefined}>
          <div className="home-features__copy">
            <p className="eyebrow">{thai ? "สำรวจ MUVERSE" : "EXPLORE MUVERSE"}</p>
            <h1>{(thai ? feature.thaiTitle : feature.title).map((line) => <span key={line}>{line}</span>)}</h1>
            <p className="home-features__description">{thai ? feature.thaiDescription : feature.description}</p>
            <button type="button" className="home-features__action" onClick={() => onOpen(feature.id)}>
              {thai ? feature.thaiAction : feature.action}
            </button>
          </div>
          <div className="home-features__visual" aria-hidden="true">
            {/* Figma artwork and lighting are distinct layers. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img className="home-features__lighting" src={`/home-features/${feature.id}-lighting.svg`} width={784} height={561} alt="" />
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img className="home-features__artwork" src={`/home-features/${feature.id}.png`} width={1254} height={1254} alt=""
              fetchPriority={index === 0 ? "high" : "low"} />
          </div>
        </div>;
      })}
    </div>
    <div className="home-features__pagination">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={`/home-features/${activeFeature.id}-position.svg`} width={74} height={8} alt="" />
      <div role="group" className="home-features__dots" aria-label={thai ? "เลือกฟีเจอร์" : "Choose a feature"}>
        {FEATURES.map((feature, index) => <button key={feature.id} type="button" aria-current={position.current === index ? "true" : undefined}
          aria-label={(thai ? feature.thaiTitle : feature.title).join(" ")} onClick={() => setPosition(({ current }) =>
            current === index ? { current, previous: null, direction: 1 }
              : { current: index, previous: motionAllowed ? current : null, direction: index > current ? 1 : -1 })} />)}
      </div>
    </div>
  </section>;
}

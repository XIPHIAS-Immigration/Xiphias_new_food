"use client";
import { useEffect } from "react";

/**
 * Phones only: slides the sticky header away while scrolling down and brings it back on any scroll up,
 * so reading a product or article gets the whole screen. Never hides near the top of the page,
 * while the search box is in use, or while a menu/drawer has locked page scrolling.
 */
export function HeaderAutoHide() {
  useEffect(() => {
    const h = document.querySelector<HTMLElement>("header[data-site-header]");
    if (!h) return;
    let last = window.scrollY;
    let ticking = false;
    const update = () => {
      const y = window.scrollY;
      const busy = h.contains(document.activeElement) || document.body.style.overflow === "hidden";
      if (window.innerWidth >= 768 || y < 160 || busy || y < last - 6) h.dataset.hide = "false";
      else if (y > last + 6) h.dataset.hide = "true";
      last = y;
      ticking = false;
    };
    const onScroll = () => { if (!ticking) { ticking = true; requestAnimationFrame(update); } };
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => { window.removeEventListener("scroll", onScroll); window.removeEventListener("resize", onScroll); };
  }, []);
  return null;
}

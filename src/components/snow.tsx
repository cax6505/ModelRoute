"use client";

import { useEffect, useRef } from "react";
import { startSnow } from "@/lib/snow";

/** Falling snow behind every page, and the drift where the page ends. */
export function Snow() {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => (canvas.current ? startSnow(canvas.current) : undefined), []);
  return (
    <>
      <canvas ref={canvas} aria-hidden="true" className="snow" />
      <div aria-hidden="true" className="snow-drift" />
    </>
  );
}

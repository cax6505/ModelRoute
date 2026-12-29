import type { CSSProperties } from "react";

const FLAKES = 80;

/** Spread evenly but without a visible pattern, and the same on every render. */
const scatter = (index: number, step: number) => (index * step) % 1;

const flakes = Array.from({ length: FLAKES }, (_, index) => {
  // 0 is far away: small, faint and slow. 1 is close.
  const depth = scatter(index, 0.7548);
  const fall = 26 - depth * 14;
  return {
    "--x": `${(scatter(index, 0.618) * 100).toFixed(2)}%`,
    "--size": `${(2.5 + depth * 3.5).toFixed(1)}px`,
    "--strength": (0.4 + depth * 0.5).toFixed(2),
    "--fall": `${fall.toFixed(1)}s`,
    // Negative, so the sky is already full on the first frame.
    "--delay": `${(-scatter(index, 0.5698) * fall).toFixed(1)}s`,
    "--sway": `${(12 + scatter(index, 0.3247) * 28).toFixed(0)}px`,
    "--sway-time": `${(4 + scatter(index, 0.4503) * 4).toFixed(1)}s`,
  } as CSSProperties;
});

/** Falling snow behind every page, and the drift where the page ends. */
export function Snow() {
  return (
    <>
      <div aria-hidden="true" className="snow">
        {flakes.map((style, index) => (
          <span key={index} style={style} />
        ))}
      </div>
      <div aria-hidden="true" className="snow-drift" />
    </>
  );
}

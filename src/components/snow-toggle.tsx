"use client";

import { Snowflake } from "lucide-react";
import { IconButton } from "@/components/design-system";

/** The stylesheet dims the icon when snow is off, so the saved choice never flickers. */
export function SnowToggle() {
  const toggle = () => {
    const root = document.documentElement;
    const next = root.dataset.snow === "off" ? "on" : "off";
    root.dataset.snow = next;
    try {
      localStorage.setItem("modelroute-snow", next);
    } catch {
      // Private windows can refuse storage; the snow still changes.
    }
  };
  return (
    <IconButton label="Turn snow on or off" onClick={toggle} className="motion-reduce:hidden">
      <Snowflake aria-hidden="true" className="size-4 [[data-snow=off]_&]:opacity-40" />
    </IconButton>
  );
}

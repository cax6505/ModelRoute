"use client";

import { Moon, Sun } from "lucide-react";
import { IconButton } from "@/components/design-system";

/** Both icons are rendered; the stylesheet shows one, so nothing flickers. */
export function ThemeToggle() {
  const toggle = () => {
    const root = document.documentElement;
    const next = root.dataset.theme === "dark" ? "light" : "dark";
    root.dataset.theme = next;
    try {
      localStorage.setItem("modelroute-theme", next);
    } catch {
      // Private windows can refuse storage; the theme still changes.
    }
  };
  return (
    <IconButton label="Switch between light and dark" onClick={toggle}>
      <Moon aria-hidden="true" className="size-4 [[data-theme=dark]_&]:hidden" />
      <Sun aria-hidden="true" className="hidden size-4 [[data-theme=dark]_&]:block" />
    </IconButton>
  );
}

import type { Metadata, Viewport } from "next";
import { Bricolage_Grotesque, Geist, Geist_Mono } from "next/font/google";
import { Snow } from "@/components/snow";
import "./globals.css";

const bricolage = Bricolage_Grotesque({ subsets: ["latin"], variable: "--font-bricolage" });
const geist = Geist({ subsets: ["latin"], variable: "--font-geist" });
const geistMono = Geist_Mono({ subsets: ["latin"], variable: "--font-geist-mono" });

export const metadata: Metadata = {
  title: { default: "ModelRoute: free AI models, checked answers", template: "%s · ModelRoute" },
  description:
    "One OpenAI-compatible endpoint for free AI models. It checks answers, tracks every free limit, and learns overnight which model is best at your work.",
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f6f4ef" },
    { media: "(prefers-color-scheme: dark)", color: "#171613" },
  ],
};

// Runs before the first paint so the saved theme and snow choice never flash.
const THEME_SCRIPT = `try{var t=localStorage.getItem("modelroute-theme");document.documentElement.dataset.theme=t==="dark"||t==="light"?t:matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light";if(localStorage.getItem("modelroute-snow")==="off")document.documentElement.dataset.snow="off"}catch(e){}`;

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html
      // Lets Next.js jump to the top on a change of page instead of gliding.
      data-scroll-behavior="smooth"
      lang="en"
      data-theme="light"
      suppressHydrationWarning
      className={`${bricolage.variable} ${geist.variable} ${geistMono.variable}`}
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body>
        <Snow />
        {children}
      </body>
    </html>
  );
}

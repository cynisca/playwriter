import type { Fixture } from "../types.ts";

export const fixtures: Fixture[] = [
  {
    id: "01-simple-landing",
    file: "01-simple-landing.html",
    title: "Simple landing",
    description: "floor case — minimal interactive elements",
  },
  {
    id: "02-login-form",
    file: "02-login-form.html",
    title: "Login form",
    description: "form-heavy — labels, inputs, checkbox, submit",
  },
  {
    id: "03-hackernews",
    file: "03-hackernews.html",
    title: "Hacker News front page",
    description: "dense list-heavy real-world page — listitem chain target",
  },
  {
    id: "04-github-home",
    file: "04-github-home.html",
    title: "GitHub home (logged out)",
    description: "nav-heavy real-world page — deep wrapper structure",
  },
  {
    id: "05-gcp-billing",
    liveUrl:
      "https://console.cloud.google.com/billing/018231-E0A1DF-2239F9/reports",
    title: "GCP billing reports (live, authenticated)",
    description:
      "live SPA fixture — Cloud Console billing reports. Requires the playwriter session to be logged into Google.",
  },
  {
    id: "06-superwall-dashboard",
    liveUrl: "https://superwall.com/dashboard",
    title: "Superwall dashboard (live, authenticated)",
    description:
      "live SPA fixture — Superwall dashboard. Exercises Next.js middleware redirect that detaches the goto frame; requires the goto detach-recovery path. Session must be signed into superwall.com.",
  },
];

import type { MustLocateItem } from '../types.ts';

export const mustLocate: Record<string, MustLocateItem[]> = {
  '01-simple-landing': [
    { role: 'heading', name: 'Welcome' },
    { role: 'link', name: 'Home' },
    { role: 'link', name: 'Pricing' },
    { role: 'link', name: 'Docs' },
    { role: 'link', name: 'Sign in' },
    { role: 'button', name: 'Sign up' },
    { role: 'button', name: 'Get started' },
    { role: 'link', name: 'Learn more' },
    { role: 'link', name: 'Privacy' },
    { role: 'link', name: 'Terms' },
  ],
  '02-login-form': [
    { role: 'heading', name: 'Sign in' },
    { role: 'textbox', name: 'Email' },
    { role: 'textbox', name: 'Password' },
    { role: 'checkbox', name: 'Remember me' },
    { role: 'button', name: 'Sign in' },
    { role: 'link', name: 'Forgot password?' },
    { role: 'link', name: 'Create account' },
  ],
  // Stable HN nav. We deliberately avoid story titles (rotate constantly).
  '03-hackernews': [
    { role: 'link', name: 'new' },
    { role: 'link', name: 'past' },
    { role: 'link', name: 'comments' },
    { role: 'link', name: 'ask' },
    { role: 'link', name: 'show' },
    { role: 'link', name: 'jobs' },
    { role: 'link', name: 'submit' },
    { role: 'link', name: 'login' },
  ],
  // GitHub home (logged out) — stable nav and hero CTAs.
  '04-github-home': [
    { role: 'link', name: 'Skip to content' },
    { role: 'link', name: 'Pricing' },
    { role: 'link', name: 'Sign in' },
    { role: 'link', name: 'Sign up' },
    { role: 'button', name: 'Platform' },
    { role: 'button', name: 'Solutions' },
    { role: 'button', name: 'Resources' },
    { role: 'button', name: 'Open Source' },
    { role: 'button', name: 'Enterprise' },
  ],
  // GCP cloud billing reports — top chrome and Cost-management side-nav.
  // Names taken verbatim from a frozen playwriter snapshot.
  '05-gcp-billing': [
    { role: 'link', name: 'Skip to main content' },
    { role: 'link', name: 'Google Cloud Platform Home' },
    { role: 'link', name: 'Billing' },
    { role: 'link', name: 'Reports' },
    { role: 'link', name: 'Cost table, 2 of 6' },
    { role: 'link', name: 'Cost breakdown, 3 of 6' },
    { role: 'link', name: 'Budgets & alerts, 4 of 6' },
    { role: 'button', name: 'Cost management' },
    { role: 'button', name: 'Cost optimization' },
    { role: 'button', name: 'Payments' },
    { role: 'button', name: 'Billing management' },
    { role: 'button', name: 'Navigation menu (.)' },
    { role: 'button', name: 'Activate Cloud Shell (G then S)' },
  ],
  // Superwall dashboard — stable navigation chrome and the per-user
  // identity headings. Apps listed in the search results rotate as the
  // user adds/removes apps, so we deliberately avoid those.
  '06-superwall-dashboard': [
    { role: 'link', name: 'Logo' },
    { role: 'link', name: 'AI Experiments' },
    { role: 'link', name: 'Paywall Inspo' },
    { role: 'heading', name: 'Fahim Zahur' },
    { role: 'heading', name: 'fahim.zahur@gmail.com' },
    { role: 'textbox', name: 'Search Apps' },
  ],
};

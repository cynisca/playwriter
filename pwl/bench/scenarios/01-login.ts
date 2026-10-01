// Login flow on the 02-login-form fixture.
//
// Realistic agent pattern: the agent snapshots once to see the form, fills
// fields, clicks submit, snapshots again to verify the post-state. Each
// snapshot in `current` returns the full form contents; primitives skip
// the intermediate observations and trust the action's ok/fail return.

import type { Scenario } from './types.ts'

const EMAIL = 'user@example.com'
const PASSWORD = 'hunter2'

export function createScenario({ fixtureUrl }: { fixtureUrl: string }): Scenario {
  return {
    id: '01-login',
    fixtureUrl,
    description: 'Fill email + password, submit, verify post-state.',
    expectedFinalOutput: 'Welcome back',

    // Current style: navigate via -e, observe via snapshot, action via -e,
    // optionally snapshot between actions to verify (we inline a single mid-
    // flow snapshot, modelling a thoughtful agent — pessimistic agents would
    // snapshot after every action, doubling the cost).
    current: [
      {
        description: 'navigate + initial snapshot',
        command: [
          '-e',
          `await page.goto(${JSON.stringify(fixtureUrl)}, {waitUntil: "domcontentloaded"}); console.log(await snapshot({page, showDiffSinceLastCall: false}));`,
        ],
      },
      {
        description: 'fill email',
        command: ['-e', `await page.getByRole("textbox", {name: "Email"}).fill(${JSON.stringify(EMAIL)})`],
      },
      {
        description: 'fill password',
        command: ['-e', `await page.getByRole("textbox", {name: "Password"}).fill(${JSON.stringify(PASSWORD)})`],
      },
      {
        description: 'click Sign in',
        command: [
          '-e',
          `await page.getByRole("button", {name: "Sign in"}).click(); await page.waitForLoadState("domcontentloaded").catch(()=>{});`,
        ],
      },
      {
        description: 'verify post-state via snapshot',
        command: ['-e', `console.log(await snapshot({page, showDiffSinceLastCall: false}));`],
      },
    ],

    primitives: [
      { description: 'navigate', command: ['goto', fixtureUrl] },
      { description: 'fill email', command: ['fill', 'Email', EMAIL] },
      { description: 'fill password', command: ['fill', 'Password', PASSWORD] },
      { description: 'click Sign in', command: ['click', 'Sign in'] },
      { description: 'verify post-state via snapshot', command: ['snapshot'] },
    ],
  }
}

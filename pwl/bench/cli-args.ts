// Hand-rolled flag extraction. We use this instead of node:util.parseArgs
// because pwl's argv shape mixes positionals (the subcommand, the action's
// name argument) with flags in arbitrary order, which parseArgs handles
// awkwardly with subcommands. Each helper returns the matched value (if
// any) plus the remaining argv with the flag stripped.

export interface ExtractFlagResult {
  value?: string;   // "" if the flag appeared with no value, undefined if absent
  rest: string[];
}

export interface ExtractValuedFlagResult {
  value?: string;
  rest: string[];
}

// Boolean-style flag: --raw or --raw=value (rare). Returns "" when present
// without a value, undefined when absent.
export function extractFlag(argv: string[], name: string): ExtractFlagResult {
  const rest: string[] = [];
  let value: string | undefined;
  for (const a of argv) {
    if (a === `--${name}`) {
      value = "";
    } else if (a.startsWith(`--${name}=`)) {
      value = a.slice(name.length + 3);
    } else {
      rest.push(a);
    }
  }
  return { value, rest };
}

// Valued flag: --pipeline=foo, --pipeline foo, or (when name is one char)
// -p foo. Single-char short form is only honored when name.length === 1
// — keeps `extractValuedFlag(args, "role")` from accidentally eating `-r`.
export function extractValuedFlag(argv: string[], name: string): ExtractValuedFlagResult {
  const rest: string[] = [];
  let value: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith(`--${name}=`)) {
      value = a.slice(name.length + 3);
    } else if (a === `--${name}` && i + 1 < argv.length) {
      value = argv[i + 1];
      i++;
    } else if (a === `-${name[0]}` && name.length === 1 && i + 1 < argv.length) {
      value = argv[i + 1];
      i++;
    } else {
      rest.push(a);
    }
  }
  return { value, rest };
}

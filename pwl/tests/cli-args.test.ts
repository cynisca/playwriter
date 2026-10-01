import { describe, it, expect } from "vitest";
import { extractFlag, extractValuedFlag } from "../bench/cli-args.ts";

describe("extractFlag", () => {
  it("returns undefined value when flag is absent, leaving rest unchanged", () => {
    const { value, rest } = extractFlag(["snapshot", "main", "--timeout=5000"], "raw");
    expect(value).toBeUndefined();
    expect(rest).toEqual(["snapshot", "main", "--timeout=5000"]);
  });

  it("returns empty string when --name appears alone", () => {
    const { value, rest } = extractFlag(["snapshot", "--raw", "main"], "raw");
    expect(value).toBe("");
    expect(rest).toEqual(["snapshot", "main"]);
  });

  it("returns the value when --name=value", () => {
    const { value, rest } = extractFlag(["--candidate=foo", "bench"], "candidate");
    expect(value).toBe("foo");
    expect(rest).toEqual(["bench"]);
  });

  it("returns empty string for --name= (explicit empty value)", () => {
    const { value, rest } = extractFlag(["--raw=", "main"], "raw");
    expect(value).toBe("");
    expect(rest).toEqual(["main"]);
  });

  it("last instance wins when --name appears multiple times", () => {
    const { value, rest } = extractFlag(["--raw=first", "x", "--raw=second"], "raw");
    expect(value).toBe("second");
    expect(rest).toEqual(["x"]);
  });

  it("last instance wins when mixing --name and --name=value", () => {
    const { value, rest } = extractFlag(["--raw", "x", "--raw=final"], "raw");
    expect(value).toBe("final");
    expect(rest).toEqual(["x"]);
  });

  it("does not match a flag with a longer name (substring guard)", () => {
    const { value, rest } = extractFlag(["--namespace=foo", "main"], "name");
    expect(value).toBeUndefined();
    expect(rest).toEqual(["--namespace=foo", "main"]);
  });

  it("does not match --name-other (different flag)", () => {
    const { value, rest } = extractFlag(["--raw-mode", "x"], "raw");
    expect(value).toBeUndefined();
    expect(rest).toEqual(["--raw-mode", "x"]);
  });

  it("preserves order of remaining args", () => {
    const { value, rest } = extractFlag(["a", "--raw", "b", "c", "d"], "raw");
    expect(value).toBe("");
    expect(rest).toEqual(["a", "b", "c", "d"]);
  });

  it("handles empty argv", () => {
    const { value, rest } = extractFlag([], "raw");
    expect(value).toBeUndefined();
    expect(rest).toEqual([]);
  });

  it("preserves a value that contains '=' characters", () => {
    const { value, rest } = extractFlag(["--data=key=val=more"], "data");
    expect(value).toBe("key=val=more");
    expect(rest).toEqual([]);
  });
});

describe("extractValuedFlag", () => {
  it("returns undefined value when flag is absent", () => {
    const { value, rest } = extractValuedFlag(["snapshot", "main"], "pipeline");
    expect(value).toBeUndefined();
    expect(rest).toEqual(["snapshot", "main"]);
  });

  it("handles --name=value form", () => {
    const { value, rest } = extractValuedFlag(["--pipeline=collapse-passthrough", "main"], "pipeline");
    expect(value).toBe("collapse-passthrough");
    expect(rest).toEqual(["main"]);
  });

  it("handles --name value (two-arg form)", () => {
    const { value, rest } = extractValuedFlag(["snapshot", "--pipeline", "foo", "main"], "pipeline");
    expect(value).toBe("foo");
    expect(rest).toEqual(["snapshot", "main"]);
  });

  it("handles -x value short form when name.length === 1", () => {
    const { value, rest } = extractValuedFlag(["-s", "5", "main"], "s");
    expect(value).toBe("5");
    expect(rest).toEqual(["main"]);
  });

  it("does NOT treat -r as short form when calling with name='role'", () => {
    const { value, rest } = extractValuedFlag(["-r", "admin", "main"], "role");
    expect(value).toBeUndefined();
    expect(rest).toEqual(["-r", "admin", "main"]);
  });

  it("does NOT match short form when name.length > 1 even if first char matches", () => {
    const { value, rest } = extractValuedFlag(["-p", "foo"], "pipeline");
    expect(value).toBeUndefined();
    expect(rest).toEqual(["-p", "foo"]);
  });

  it("returns empty string for --name= (explicit empty value)", () => {
    const { value, rest } = extractValuedFlag(["--pipeline=", "main"], "pipeline");
    expect(value).toBe("");
    expect(rest).toEqual(["main"]);
  });

  it("--name at end of argv with no following value: arg is kept in rest, value undefined", () => {
    // Per the implementation: the `a === --name` branch requires i+1 < argv.length,
    // so a trailing --name falls through to the else and is pushed onto rest.
    const { value, rest } = extractValuedFlag(["snapshot", "main", "--pipeline"], "pipeline");
    expect(value).toBeUndefined();
    expect(rest).toEqual(["snapshot", "main", "--pipeline"]);
  });

  it("-x at end of argv with no following value: arg is kept in rest, value undefined", () => {
    const { value, rest } = extractValuedFlag(["snapshot", "-s"], "s");
    expect(value).toBeUndefined();
    expect(rest).toEqual(["snapshot", "-s"]);
  });

  it("preserves value containing spaces in --name=val form", () => {
    const { value, rest } = extractValuedFlag(["--label=val with spaces", "main"], "label");
    expect(value).toBe("val with spaces");
    expect(rest).toEqual(["main"]);
  });

  it("last instance wins when flag appears multiple times", () => {
    const { value, rest } = extractValuedFlag(["--pipeline=a", "x", "--pipeline=b"], "pipeline");
    expect(value).toBe("b");
    expect(rest).toEqual(["x"]);
  });

  it("preserves order of remaining args", () => {
    const { value, rest } = extractValuedFlag(["a", "b", "--pipeline", "p", "c", "d"], "pipeline");
    expect(value).toBe("p");
    expect(rest).toEqual(["a", "b", "c", "d"]);
  });

  it("does not match a flag with a longer name (substring guard)", () => {
    const { value, rest } = extractValuedFlag(["--pipelines=foo", "main"], "pipeline");
    expect(value).toBeUndefined();
    expect(rest).toEqual(["--pipelines=foo", "main"]);
  });

  it("handles empty argv", () => {
    const { value, rest } = extractValuedFlag([], "pipeline");
    expect(value).toBeUndefined();
    expect(rest).toEqual([]);
  });

  it("two-arg form: value can itself look like a flag (consumed verbatim)", () => {
    const { value, rest } = extractValuedFlag(["--pipeline", "--weird", "main"], "pipeline");
    expect(value).toBe("--weird");
    expect(rest).toEqual(["main"]);
  });

  it("realistic pwl argv: subcommand + positional + valued flag mixed", () => {
    const { value, rest } = extractValuedFlag(
      ["snapshot", "main", "--pipeline=collapse-passthrough+drop-redundant-ids"],
      "pipeline",
    );
    expect(value).toBe("collapse-passthrough+drop-redundant-ids");
    expect(rest).toEqual(["snapshot", "main"]);
  });
});

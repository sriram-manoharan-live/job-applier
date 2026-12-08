import { describe, expect, it } from "vitest";
import {
  REDACTED,
  createRedactor,
  stringLeaves,
} from "../../../src/log/redact.ts";

// Built at run time so no SSN-like literal sits in the repo.
const ssn = ["123", "45", "6789"].join("-");

describe("stringLeaves", () => {
  it("collects nested string leaves and ignores other types", () => {
    const value = { a: "x1", b: [{ c: "y2" }, 3, null, true], d: { e: "z3" } };
    expect(stringLeaves(value)).toEqual(["x1", "y2", "z3"]);
  });

  it("survives cycles and shared references", () => {
    const shared = { s: "once" };
    const root: Record<string, unknown> = { a: shared, b: shared };
    root.self = root;
    expect(stringLeaves(root)).toEqual(["once"]);
  });
});

describe("createRedactor", () => {
  it("replaces emails, SSN-like strings and phone numbers", () => {
    const redact = createRedactor([]).text;
    expect(redact("mail a.b+c@mail.example.com now")).toBe(
      `mail ${REDACTED} now`,
    );
    expect(redact(`ssn ${ssn}`)).toBe(`ssn ${REDACTED}`);
    expect(redact("ssn 123456789")).toBe(`ssn ${REDACTED}`);
    for (const phone of [
      "212-555-0123",
      "(212) 555-0123",
      "212.555.0123",
      "+1 212 555 0123",
      "2125550123",
      "555-0123",
    ]) {
      expect(redact(`call ${phone} ok`)).toBe(`call ${REDACTED} ok`);
    }
  });

  it("leaves ordinary numbers alone", () => {
    const redact = createRedactor([]).text;
    expect(redact("step 3 took 1234 ms in 2026")).toBe(
      "step 3 took 1234 ms in 2026",
    );
  });

  it("scrubs sensitive values case-insensitively, longest first", () => {
    const redact = createRedactor(["Jane", "Jane Doe", "Jane Doe"]).text;
    expect(redact("hello JANE  DOE and jane")).toBe(
      `hello ${REDACTED} and ${REDACTED}`,
    );
  });

  it("escapes regex metacharacters and trims values", () => {
    const redact = createRedactor(["  C++ (senior)  "]).text;
    expect(redact("role: c++ (senior).")).toBe(`role: ${REDACTED}.`);
  });

  it("ignores short and empty sensitive values", () => {
    const redact = createRedactor(["", "Y", "NY"]).text;
    expect(redact("NY yes Y")).toBe("NY yes Y");
  });

  it("matches whole words only", () => {
    const redact = createRedactor(["Yes", "Engineer"]).text;
    expect(redact("eyes engineering Yes Engineer")).toBe(
      `eyes engineering ${REDACTED} ${REDACTED}`,
    );
  });

  it("treats + as whitespace inside values (form encoding)", () => {
    expect(
      createRedactor(["Zebulon Quillfeather"]).text("n=Zebulon+Quillfeather"),
    ).toBe(`n=${REDACTED}`);
  });

  it("matches composed and decomposed accents alike", () => {
    const redact = createRedactor(["Jose\u0301 Nu\u0301n\u0303ez"]).text;
    expect(redact("hi Jos\u00e9 N\u00fa\u00f1ez")).toBe(`hi ${REDACTED}`);
  });

  it("redacts non-ASCII email domains", () => {
    expect(createRedactor().text("to jane@ex\u00e4mple.com")).toBe(
      `to ${REDACTED}`,
    );
  });

  it("keeps UUIDs and identifiers intact", () => {
    const uuid = "1f3e2a10-a123-4567-89ab-0123456789ab";
    expect(createRedactor().text(uuid)).toBe(uuid);
  });

  it("path() scrubs values and emails but keeps numeric IDs", () => {
    const r = createRedactor(["Zebulon"]);
    expect(r.path("/jobs/4012345678/Zebulon/a@b.example")).toBe(
      `/jobs/4012345678/${REDACTED}/${REDACTED}`,
    );
  });

  it("add() scrubs values learned later", () => {
    const r = createRedactor();
    expect(r.text("code hunter2x")).toBe("code hunter2x");
    r.add(["hunter2x"]);
    expect(r.text("code hunter2x")).toBe(`code ${REDACTED}`);
  });

  it("treats a bare string as one value, not its characters", () => {
    const r = createRedactor("hunter2pass");
    r.add("s3cretcode");
    expect(r.text("pw hunter2pass s3cretcode")).toBe(
      `pw ${REDACTED} ${REDACTED}`,
    );
  });

  it("matches values next to digits and multi-word values without separators", () => {
    const r = createRedactor(["Zebulon Quillfeather", "Faketown"]);
    expect(
      r.text(
        "u Faketown123 ZebulonQuillfeather zebulon.quillfeather zebulon_quillfeather",
      ),
    ).toBe(`u ${REDACTED}123 ${REDACTED} ${REDACTED} ${REDACTED}`);
  });

  it("matches a phone value in any formatting, even in paths", () => {
    const r = createRedactor(["(212) 555-0142"]);
    expect(r.path("/u/2125550142/212-555-0142")).toBe(
      `/u/${REDACTED}/${REDACTED}`,
    );
    expect(r.path("/jobs/92125550142")).toBe("/jobs/92125550142");
  });

  it("redacts long and apostrophe email local parts", () => {
    const redact = createRedactor().text;
    expect(redact(`to ${"a".repeat(70)}@example.com`)).toBe(`to ${REDACTED}`);
    expect(redact("to o'brien@example.com")).toBe(`to ${REDACTED}`);
    expect(redact("'a@b.example'")).toBe(`'${REDACTED}'`);
  });

  it("path() redacts separated SSN and phone forms but not bare digit runs", () => {
    const r = createRedactor();
    expect(
      r.path(
        `/verify/${ssn}/call/212-555-0199/x/(212) 555-0199/+1-212-555-0199`,
      ),
    ).toBe(`/verify/${REDACTED}/call/${REDACTED}/x/${REDACTED}/${REDACTED}`);
    expect(r.path("/jobs/4012345678/987654321")).toBe(
      "/jobs/4012345678/987654321",
    );
  });

  it("matches a phone value with or without its country code", () => {
    const withCc = createRedactor(["+1 212 555 0142"]);
    expect(withCc.path("/u/2125550142/12125550142/+1-212-555-0142")).toBe(
      `/u/${REDACTED}/${REDACTED}/${REDACTED}`,
    );
    const national = createRedactor(["212-555-0142"]);
    expect(national.path("/u/12125550142/2125550142")).toBe(
      `/u/${REDACTED}/${REDACTED}`,
    );
    expect(national.path("/jobs/92125550142")).toBe("/jobs/92125550142");
  });

  it("redacts emails with non-ASCII local parts", () => {
    expect(createRedactor().text("to jos\u00e9@example.com")).toBe(
      `to ${REDACTED}`,
    );
  });

  it("does not match numeric values inside longer numbers", () => {
    const r = createRedactor(["2019"]);
    expect(r.path("/jobs/4020195555")).toBe("/jobs/4020195555");
    expect(r.text("class of 2019, took 20190 ms")).toBe(
      `class of ${REDACTED}, took 20190 ms`,
    );
  });

  it("stays linear on apostrophe runs", () => {
    const start = performance.now();
    createRedactor().text("a'".repeat(40_000));
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it("catches reordered name parts, JSON-escaped newlines and international phones", () => {
    const r = createRedactor(["Zebulon Quillfeather", "line one\nline two"]);
    expect(r.text("Quillfeather, Zebulon")).toBe(`${REDACTED}, ${REDACTED}`);
    expect(r.text('fill("line one\\nline two")')).toBe(`fill("${REDACTED}")`);
    expect(r.text("call +44 20 7946 0958 or +91 98765 43210")).toBe(
      `call ${REDACTED} or ${REDACTED}`,
    );
  });

  it("stays linear on long input without matches", () => {
    const r = createRedactor(["Zebulon"]);
    const long = "a".repeat(200_000);
    const start = performance.now();
    r.text(long);
    r.path(long);
    expect(performance.now() - start).toBeLessThan(1000);
  });
});
